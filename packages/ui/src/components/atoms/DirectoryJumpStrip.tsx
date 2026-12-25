import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { scrollBehaviorForMotion } from '../../hooks/keyboardNav.js';
import { useHorizontalScrollFade } from '../../hooks/useHorizontalScrollFade.js';
import { useStickySubbarOffset } from '../../hooks/useStickySubbarOffset.js';
import { cx } from '../../lib/cx.js';
import styles from './DirectoryJumpStrip.module.css';

export interface DirectoryJumpStripItem {
  readonly id: string;
  readonly label: string;
  readonly count?: number | undefined;
  readonly ariaLabel?: string | undefined;
  readonly title?: string | undefined;
  readonly onSelect?: (() => void) | undefined;
}

export interface DirectoryJumpStripProps {
  readonly items: readonly DirectoryJumpStripItem[];
  readonly ariaLabel: string;
  readonly compact?: boolean;
  readonly showCounts?: boolean;
}

const CLICK_SCROLL_LOCK_MS = 900;
const SCROLL_CONVERGENCE_FALLBACK_MS = 450;
const SCROLL_CONVERGENCE_TOLERANCE_PX = 16;
const MAX_CONVERGENCE_PASSES = 2;
const TOP_OF_PAGE_GUARD_PX = 32;
const TOP_PIN_RELEASE_SCROLL_Y = 60;
const BOTTOM_OF_PAGE_GUARD_PX = 28;
const DEFAULT_STICKY_THRESHOLD_PX = 140;
const STICKY_THRESHOLD_BUFFER_PX = 24;
const STICKY_TOP_TOLERANCE_PX = 2;
const MOBILE_TOPBAR_AUTOHIDE_MAX_WIDTH = 1023;
const TOPBAR_HIDE_MIN_SCROLL_Y = 140;
const TOPBAR_HIDE_DELTA_PX = 18;
const MOBILE_JUMP_OFFSET_GAP_PX = 12;
const DEFAULT_TOPBAR_HEIGHT_PX = 58;
const DEFAULT_JUMP_STRIP_HEIGHT_PX = 48;

function isNearBottomOfPage(): boolean {
  const scrollHeight = document.documentElement.scrollHeight;
  const innerHeight = window.innerHeight;
  return (
    scrollHeight > innerHeight + TOP_OF_PAGE_GUARD_PX &&
    window.scrollY + innerHeight >= scrollHeight - BOTTOM_OF_PAGE_GUARD_PX
  );
}

function resolveActiveSectionId(orderedIds: readonly string[], navEl: HTMLElement | null): string | null {
  const firstId = orderedIds[0] ?? null;
  if (!firstId) {
    return null;
  }

  const scrollY = window.scrollY;
  if (scrollY <= TOP_OF_PAGE_GUARD_PX) {
    return firstId;
  }

  const targets: Array<{ id: string; el: HTMLElement }> = [];
  for (const id of orderedIds) {
    const el = document.getElementById(id);
    if (el) {
      targets.push({ id, el });
    }
  }
  const lastTarget = targets.at(-1);
  if (!lastTarget) {
    return firstId;
  }

  if (isNearBottomOfPage()) {
    return lastTarget.id;
  }

  const navBottom = navEl ? navEl.getBoundingClientRect().bottom : 0;
  const threshold = navBottom > 0 ? navBottom + STICKY_THRESHOLD_BUFFER_PX : DEFAULT_STICKY_THRESHOLD_PX;

  let active = firstId;
  for (const { id, el } of targets) {
    if (el.getBoundingClientRect().top <= threshold) {
      active = id;
    }
  }
  return active;
}

function syncHorizontalStripPosition(nav: HTMLElement, activeLink: HTMLElement): void {
  const maxScrollLeft = nav.scrollWidth - nav.clientWidth;
  if (maxScrollLeft <= 0) {
    return;
  }

  const navRect = nav.getBoundingClientRect();
  const linkRect = activeLink.getBoundingClientRect();
  const edgeBuffer = Math.min(36, nav.clientWidth * 0.15);
  const visibleLeft = navRect.left + edgeBuffer;
  const visibleRight = navRect.right - edgeBuffer;

  if (linkRect.left >= visibleLeft && linkRect.right <= visibleRight) {
    return;
  }

  const linkCenterOffset = nav.scrollLeft + (linkRect.left - navRect.left) + linkRect.width / 2;
  const targetLeft = Math.max(0, Math.min(maxScrollLeft, Math.round(linkCenterOffset - nav.clientWidth / 2)));

  if (Math.abs(targetLeft - nav.scrollLeft) < 1) {
    return;
  }

  if (typeof nav.scrollTo === 'function') {
    nav.scrollTo({ left: targetLeft, behavior: 'auto' });
  } else {
    nav.scrollLeft = targetLeft;
  }
}

function resolveTopbarHeightPx(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return DEFAULT_TOPBAR_HEIGHT_PX;
  }
  const inlineVal = Number.parseFloat(document.documentElement.style.getPropertyValue('--topbar-height'));
  if (Number.isFinite(inlineVal) && inlineVal > 0) {
    return inlineVal;
  }
  if (typeof window.getComputedStyle === 'function') {
    const computedVal = Number.parseFloat(
      window.getComputedStyle(document.documentElement).getPropertyValue('--topbar-height')
    );
    if (Number.isFinite(computedVal) && computedVal > 0) {
      return computedVal;
    }
  }
  return DEFAULT_TOPBAR_HEIGHT_PX;
}

function resolveTargetOffsetPx(
  targetEl: HTMLElement,
  navEl: HTMLElement | null,
  directionHint?: 'down' | 'up'
): number {
  const navRect = navEl ? navEl.getBoundingClientRect() : null;
  if (typeof window !== 'undefined' && window.innerWidth <= MOBILE_TOPBAR_AUTOHIDE_MAX_WIDTH) {
    const jumpStripHeight =
      navRect && navRect.height > 0 ? Math.round(navRect.height) : DEFAULT_JUMP_STRIP_HEIGHT_PX;
    const topbarHeight = resolveTopbarHeightPx();
    const downwardOffset = jumpStripHeight + MOBILE_JUMP_OFFSET_GAP_PX;
    const upwardOffset = topbarHeight + jumpStripHeight + MOBILE_JUMP_OFFSET_GAP_PX;
    const targetDocumentTop = targetEl.getBoundingClientRect().top + window.scrollY;
    const isTopbarCurrentlyHidden = document.documentElement.dataset['topbarHidden'] === 'true';

    if (directionHint === 'down') {
      const targetScrollY = Math.max(0, targetDocumentTop - downwardOffset);
      if (isTopbarCurrentlyHidden || targetScrollY > TOPBAR_HIDE_MIN_SCROLL_Y) {
        return downwardOffset;
      }
      return upwardOffset;
    }
    if (directionHint === 'up') {
      return upwardOffset;
    }

    const estimatedDownScrollY = Math.max(0, targetDocumentTop - downwardOffset);
    const isJumpingDown = estimatedDownScrollY > window.scrollY;
    const crossesHideThreshold =
      estimatedDownScrollY > TOPBAR_HIDE_MIN_SCROLL_Y &&
      (isTopbarCurrentlyHidden || estimatedDownScrollY - window.scrollY >= TOPBAR_HIDE_DELTA_PX);

    return isJumpingDown && crossesHideThreshold ? downwardOffset : upwardOffset;
  }

  const computedMarginTop =
    typeof window.getComputedStyle === 'function'
      ? Number.parseFloat(window.getComputedStyle(targetEl).scrollMarginTop)
      : Number.NaN;
  const navBottom = navRect ? navRect.bottom : 0;
  const fallbackOffset = navBottom > 0 ? navBottom + 8 : DEFAULT_STICKY_THRESHOLD_PX;
  return Number.isFinite(computedMarginTop) && computedMarginTop > 0 ? computedMarginTop : fallbackOffset;
}

function scrollToSectionTarget(
  targetId: string,
  navEl: HTMLElement | null,
  onSettled?: () => void
): () => void {
  const targetEl = document.getElementById(targetId);
  if (!targetEl || typeof window.scrollTo !== 'function') {
    onSettled?.();
    return () => {};
  }

  const offsetPx = resolveTargetOffsetPx(targetEl, navEl);
  const targetDocumentTop = targetEl.getBoundingClientRect().top + window.scrollY;
  const maxScrollY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const clampedTop = Math.max(0, Math.min(maxScrollY, Math.round(targetDocumentTop - offsetPx)));
  const jumpDirection: 'down' | 'up' = clampedTop >= window.scrollY ? 'down' : 'up';

  window.scrollTo({
    top: clampedTop,
    behavior: scrollBehaviorForMotion(),
  });

  let cancelled = false;
  let remainingPasses = MAX_CONVERGENCE_PASSES;
  let fallbackTimer: number | null = null;

  const handleScrollSettled = (): void => {
    if (cancelled) {
      return;
    }
    window.removeEventListener('scrollend', handleScrollSettled);
    if (fallbackTimer !== null) {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }

    const currentTarget = document.getElementById(targetId);
    if (!currentTarget) {
      cancelled = true;
      onSettled?.();
      return;
    }

    const currentOffset = resolveTargetOffsetPx(currentTarget, navEl, jumpDirection);
    const rectTop = currentTarget.getBoundingClientRect().top;
    const currentMaxScrollY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const nextClampedTop = Math.max(
      0,
      Math.min(currentMaxScrollY, Math.round(rectTop + window.scrollY - currentOffset))
    );

    if (
      remainingPasses > 0 &&
      Math.abs(rectTop - currentOffset) > SCROLL_CONVERGENCE_TOLERANCE_PX &&
      Math.abs(nextClampedTop - window.scrollY) > SCROLL_CONVERGENCE_TOLERANCE_PX
    ) {
      remainingPasses -= 1;
      window.scrollTo({
        top: nextClampedTop,
        behavior: 'auto',
      });
      armListeners();
      return;
    }

    cancelled = true;
    onSettled?.();
  };

  const armListeners = (): void => {
    window.removeEventListener('scrollend', handleScrollSettled);
    if (fallbackTimer !== null) {
      window.clearTimeout(fallbackTimer);
    }
    window.addEventListener('scrollend', handleScrollSettled, { once: true });
    fallbackTimer = window.setTimeout(handleScrollSettled, SCROLL_CONVERGENCE_FALLBACK_MS);
  };

  armListeners();

  return () => {
    cancelled = true;
    window.removeEventListener('scrollend', handleScrollSettled);
    if (fallbackTimer !== null) {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
  };
}

function resolveStickyTopPx(wrapEl: HTMLElement | null): number {
  if (!wrapEl || typeof window.getComputedStyle !== 'function') {
    return 0;
  }
  const topVal = Number.parseFloat(window.getComputedStyle(wrapEl).top);
  return Number.isFinite(topVal) ? topVal : 0;
}

export const DirectoryJumpStrip: React.FC<DirectoryJumpStripProps> = ({
  items,
  ariaLabel,
  compact = false,
  showCounts = true,
}) => {
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const linkRefs = useRef<Map<string, HTMLAnchorElement>>(new Map());
  const clickLockUntilRef = useRef<number>(0);
  const pinnedTargetIdRef = useRef<string | null>(null);
  const hasLeftTopZoneRef = useRef<boolean>(false);
  const cancelConvergenceRef = useRef<(() => void) | null>(null);

  const itemIdsKey = useMemo(() => items.map((item) => item.id).join('|'), [items]);
  const navKey = `${compact ? 'az' : 'default'}:${itemIdsKey}`;
  const firstItemId = items[0]?.id ?? null;
  const lastItemId = items.at(-1)?.id ?? null;

  const [selectedActiveId, setActiveId] = useState<string | null>(firstItemId);
  const [isStuck, setIsStuck] = useState(false);

  const activeId = useMemo(() => {
    if (selectedActiveId && items.some((item) => item.id === selectedActiveId)) {
      return selectedActiveId;
    }
    return firstItemId;
  }, [selectedActiveId, items, firstItemId]);

  useHorizontalScrollFade(navRef, navKey && firstItemId && lastItemId ? navKey : '');
  useStickySubbarOffset(wrapRef, items.length > 0);

  // Deterministic, passive, rAF-throttled scroll-spy with top-of-page, bottom-of-page, and sticky-state guards.
  useEffect(() => {
    if (typeof window === 'undefined' || !itemIdsKey) {
      return;
    }
    const orderedIds = itemIdsKey.split('|').filter(Boolean);

    let pendingFrame = false;
    let rafId: number | null = null;

    const updateStuckState = (): void => {
      const sentinel = sentinelRef.current;
      if (!sentinel) {
        return;
      }
      const stickyTop = resolveStickyTopPx(wrapRef.current);
      const nextStuck =
        window.scrollY > 0 && sentinel.getBoundingClientRect().top <= stickyTop + STICKY_TOP_TOLERANCE_PX;
      setIsStuck((current) => (current === nextStuck ? current : nextStuck));
    };

    const updateActiveFromScroll = (): void => {
      pendingFrame = false;
      rafId = null;
      updateStuckState();

      if (window.scrollY > TOP_PIN_RELEASE_SCROLL_Y) {
        hasLeftTopZoneRef.current = true;
      }

      const pinnedId = pinnedTargetIdRef.current;
      if (pinnedId && window.scrollY <= TOP_PIN_RELEASE_SCROLL_Y && pinnedId !== orderedIds[0]) {
        if (hasLeftTopZoneRef.current || Date.now() >= clickLockUntilRef.current) {
          clickLockUntilRef.current = 0;
          pinnedTargetIdRef.current = null;
          cancelConvergenceRef.current?.();
          cancelConvergenceRef.current = null;
        }
      }

      if (Date.now() < clickLockUntilRef.current) {
        return;
      }

      // If the user explicitly clicked a bottom/near-bottom section that cannot scroll to the top
      // of the viewport, keep that section pinned while at the bottom until the user scrolls manually.
      if (pinnedTargetIdRef.current) {
        if (isNearBottomOfPage()) {
          const activePinned = pinnedTargetIdRef.current;
          setActiveId((current) => (current === activePinned ? current : activePinned));
          return;
        }
        pinnedTargetIdRef.current = null;
      }

      const nextId = resolveActiveSectionId(orderedIds, navRef.current);
      if (nextId) {
        setActiveId((current) => (current === nextId ? current : nextId));
      }
    };

    const scheduleUpdate = (): void => {
      if (pendingFrame) {
        return;
      }
      pendingFrame = true;
      const id = window.requestAnimationFrame(updateActiveFromScroll);
      if (pendingFrame) {
        rafId = id;
      }
    };

    const cancelClickLock = (): void => {
      clickLockUntilRef.current = 0;
      pinnedTargetIdRef.current = null;
      cancelConvergenceRef.current?.();
      cancelConvergenceRef.current = null;
    };

    updateActiveFromScroll();

    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    window.addEventListener('wheel', cancelClickLock, { passive: true });
    window.addEventListener('touchstart', cancelClickLock, { passive: true });
    window.addEventListener('pointerdown', cancelClickLock, { passive: true });

    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      cancelConvergenceRef.current?.();
      cancelConvergenceRef.current = null;
      window.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
      window.removeEventListener('wheel', cancelClickLock);
      window.removeEventListener('touchstart', cancelClickLock);
      window.removeEventListener('pointerdown', cancelClickLock);
    };
  }, [itemIdsKey]);

  // Horizontally center the active jump pill inside the strip container only (never scrollIntoView).
  useEffect(() => {
    if (!activeId) {
      return;
    }
    const nav = navRef.current;
    const activeLink = linkRefs.current.get(activeId);
    if (!nav || !activeLink) {
      return;
    }
    syncHorizontalStripPosition(nav, activeLink);
  }, [activeId]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLAnchorElement>, index: number): void => {
    if (items.length <= 1) {
      return;
    }
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % items.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + items.length) % items.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = items.length - 1;
    }
    if (nextIndex !== null) {
      event.preventDefault();
      const targetItem = items[nextIndex];
      if (targetItem) {
        linkRefs.current.get(targetItem.id)?.focus();
      }
    }
  };

  const handleLinkClick = (
    event: React.MouseEvent<HTMLAnchorElement>,
    item: DirectoryJumpStripItem
  ): void => {
    event.preventDefault();
    cancelConvergenceRef.current?.();
    cancelConvergenceRef.current = null;
    clickLockUntilRef.current = Date.now() + CLICK_SCROLL_LOCK_MS;
    pinnedTargetIdRef.current = item.id;
    hasLeftTopZoneRef.current = window.scrollY > TOP_PIN_RELEASE_SCROLL_Y;
    setActiveId(item.id);
    item.onSelect?.();

    try {
      window.history.replaceState(window.history.state, '', `#${item.id}`);
    } catch {
      // Ignore history API restrictions in sandboxed/opaque origins
    }

    // Run on next frame so any onSelect expansion (e.g., Living section) lays out before clamping scroll.
    window.requestAnimationFrame(() => {
      cancelConvergenceRef.current = scrollToSectionTarget(item.id, navRef.current, () => {
        clickLockUntilRef.current = 0;
        cancelConvergenceRef.current = null;
        if (pinnedTargetIdRef.current && !isNearBottomOfPage()) {
          pinnedTargetIdRef.current = null;
        }
      });
    });
  };

  if (items.length === 0) {
    return null;
  }

  return (
    <>
      <div
        ref={sentinelRef}
        className={cx(styles, 'jump-strip-sentinel')}
        data-jump-strip-sentinel="true"
        aria-hidden="true"
      />
      <div ref={wrapRef} className={cx(styles, 'jump-strip-wrap')} data-stuck={isStuck ? 'true' : 'false'}>
        <nav
          key={navKey}
          ref={navRef}
          aria-label={ariaLabel}
          className={cx(styles, compact ? 'jump-strip is-az' : 'jump-strip')}
        >
          {items.map((item, index) => {
            const isActive = item.id === activeId;
            return (
              <a
                key={item.id}
                ref={(node) => {
                  if (node) {
                    linkRefs.current.set(item.id, node);
                  } else {
                    linkRefs.current.delete(item.id);
                  }
                }}
                href={`#${item.id}`}
                className={cx(styles, isActive ? 'jump-link is-active' : 'jump-link')}
                aria-current={isActive ? 'location' : undefined}
                aria-label={item.ariaLabel}
                title={item.title}
                onKeyDown={(e) => {
                  handleKeyDown(e, index);
                }}
                onClick={(e) => {
                  handleLinkClick(e, item);
                }}
              >
                <span>{item.label}</span>
                {showCounts && item.count !== undefined && (
                  <>
                    {' '}
                    <span className={cx(styles, 'jump-count')}>({item.count})</span>
                  </>
                )}
              </a>
            );
          })}
        </nav>
      </div>
    </>
  );
};
