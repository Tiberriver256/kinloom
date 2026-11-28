import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useHorizontalScrollFade } from '../../hooks/useHorizontalScrollFade.js';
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

const CLICK_SCROLL_LOCK_MS = 650;
const TOP_OF_PAGE_GUARD_PX = 32;
const BOTTOM_OF_PAGE_GUARD_PX = 4;
const DEFAULT_STICKY_THRESHOLD_PX = 140;
const STICKY_THRESHOLD_BUFFER_PX = 24;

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

  const scrollHeight = document.documentElement.scrollHeight;
  const innerHeight = window.innerHeight;
  if (
    scrollHeight > innerHeight + TOP_OF_PAGE_GUARD_PX &&
    scrollY + innerHeight >= scrollHeight - BOTTOM_OF_PAGE_GUARD_PX
  ) {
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

export const DirectoryJumpStrip: React.FC<DirectoryJumpStripProps> = ({
  items,
  ariaLabel,
  compact = false,
  showCounts = true,
}) => {
  const navRef = useRef<HTMLElement | null>(null);
  const linkRefs = useRef<Map<string, HTMLAnchorElement>>(new Map());
  const clickLockUntilRef = useRef<number>(0);

  const itemIdsKey = useMemo(() => items.map((item) => item.id).join('|'), [items]);
  const navKey = `${compact ? 'az' : 'default'}:${itemIdsKey}`;
  const firstItemId = items[0]?.id ?? null;
  const lastItemId = items.at(-1)?.id ?? null;

  const [activeId, setActiveId] = useState<string | null>(firstItemId);

  useEffect(() => {
    setActiveId((current) => {
      if (current && items.some((item) => item.id === current)) {
        return current;
      }
      return firstItemId;
    });
  }, [items, firstItemId]);

  useHorizontalScrollFade(navRef, navKey && firstItemId && lastItemId ? navKey : '');

  // Deterministic, passive, rAF-throttled scroll-spy with top-of-page and bottom-of-page guards.
  useEffect(() => {
    if (typeof window === 'undefined' || !itemIdsKey) {
      return;
    }
    const orderedIds = itemIdsKey.split('|').filter(Boolean);

    let pendingFrame = false;
    let rafId: number | null = null;

    const updateActiveFromScroll = (): void => {
      pendingFrame = false;
      rafId = null;
      if (Date.now() < clickLockUntilRef.current) {
        return;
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

  if (items.length === 0) {
    return null;
  }

  return (
    <div className={cx(styles, 'jump-strip-wrap')}>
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
              onClick={() => {
                clickLockUntilRef.current = Date.now() + CLICK_SCROLL_LOCK_MS;
                setActiveId(item.id);
                item.onSelect?.();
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
  );
};
