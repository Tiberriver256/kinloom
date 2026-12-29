import type { getSuggestedSnapshotYears, MigrationEraConfig, TimeSnapshot } from '@kinloom/core';
import { classifyMigrationStage, TIME_MAX_YEAR, TIME_MIN_YEAR } from '@kinloom/core';

import type React from 'react';
import { computeRangeValueFromPointer } from '../../lib/timeFormatting.js';

export type SuggestedSnapshotYear = ReturnType<typeof getSuggestedSnapshotYears>[number];

export interface AvailableEraOption {
  readonly id: string;
  readonly label: string;
  readonly count: number;
}

export function computeAvailableErasInYear(
  rawSnapshot: TimeSnapshot | null,
  migrationEras: readonly MigrationEraConfig[],
  activeEra: string
): AvailableEraOption[] {
  if (!rawSnapshot) {
    return [];
  }
  const stageCounts = new Map<string, number>();
  for (const lane of rawSnapshot.lanes) {
    const stageId = classifyMigrationStage(lane.place, migrationEras, rawSnapshot.year);
    stageCounts.set(stageId, (stageCounts.get(stageId) ?? 0) + lane.people.length);
  }
  return migrationEras
    .filter((item) => (stageCounts.get(item.id) ?? 0) > 0 || item.id === activeEra)
    .map((item) => ({ id: item.id, label: item.label, count: stageCounts.get(item.id) ?? 0 }));
}

export function findAdjacentAnchorYears(
  suggestedYears: readonly SuggestedSnapshotYear[],
  activeYear: number
): { prevAnchorYear: number | null; nextAnchorYear: number | null } {
  let prevAnchorYear: number | null = null;
  let nextAnchorYear: number | null = null;
  for (const item of suggestedYears) {
    if (item.year < activeYear) {
      prevAnchorYear = item.year;
    } else if (item.year > activeYear && nextAnchorYear === null) {
      nextAnchorYear = item.year;
    }
  }
  return { prevAnchorYear, nextAnchorYear };
}

export function computeSliderYearFromClientX(inputEl: HTMLInputElement, clientX: number): number | null {
  const rect = inputEl.getBoundingClientRect();
  const computedThumb =
    typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
      ? Number.parseFloat(window.getComputedStyle(inputEl).getPropertyValue('--slider-thumb-size'))
      : Number.NaN;
  const fallbackThumb = typeof window !== 'undefined' && window.innerWidth <= 768 ? 22 : 16;
  const thumbSizePx = Number.isFinite(computedThumb) && computedThumb > 0 ? computedThumb : fallbackThumb;
  return computeRangeValueFromPointer({
    clientX,
    trackLeft: rect.left,
    trackWidth: rect.width,
    min: TIME_MIN_YEAR,
    max: TIME_MAX_YEAR,
    step: 1,
    thumbSizePx,
  });
}

export function attachMobileYearSheetScrollLock(): (() => void) | undefined {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return undefined;
  }
  const isMobileViewport =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 768px)').matches
      : window.innerWidth <= 768;
  if (!isMobileViewport) {
    return undefined;
  }
  const lockedScrollY = window.scrollY;
  const prevHtmlOverflow = document.documentElement.style.overflow;
  const prevHtmlOverscroll = document.documentElement.style.overscrollBehavior;
  const prevBodyPosition = document.body.style.position;
  const prevBodyTop = document.body.style.top;
  const prevBodyLeft = document.body.style.left;
  const prevBodyRight = document.body.style.right;
  const prevBodyWidth = document.body.style.width;
  document.documentElement.style.overflow = 'hidden';
  document.documentElement.style.overscrollBehavior = 'contain';
  document.body.style.position = 'fixed';
  document.body.style.top = `-${lockedScrollY}px`;
  document.body.style.left = '0';
  document.body.style.right = '0';
  document.body.style.width = '100%';
  return (): void => {
    document.documentElement.style.overflow = prevHtmlOverflow;
    document.documentElement.style.overscrollBehavior = prevHtmlOverscroll;
    document.body.style.position = prevBodyPosition;
    document.body.style.top = prevBodyTop;
    document.body.style.left = prevBodyLeft;
    document.body.style.right = prevBodyRight;
    document.body.style.width = prevBodyWidth;
    if (typeof window.scrollTo === 'function') {
      try {
        window.scrollTo(0, lockedScrollY);
      } catch {
        // Non-browser test environments may omit window.scrollTo
      }
    }
  };
}

export function attachMoreYearsDismissListeners(
  moreYearsWrapRef: React.RefObject<HTMLDivElement | null>,
  moreYearsTriggerRef: React.RefObject<HTMLButtonElement | null>,
  onClose: () => void
): () => void {
  const onPointerDown = (event: PointerEvent): void => {
    const target = event.target;
    if (target instanceof Node && moreYearsWrapRef.current?.contains(target)) {
      return;
    }
    onClose();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      moreYearsTriggerRef.current?.focus();
    }
  };
  document.addEventListener('pointerdown', onPointerDown);
  document.addEventListener('keydown', onKeyDown);
  return (): void => {
    document.removeEventListener('pointerdown', onPointerDown);
    document.removeEventListener('keydown', onKeyDown);
  };
}

export function attachStickyScrubberObserver(
  scrubberSentinelRef: React.RefObject<HTMLDivElement | null>,
  scrubberWrapRef: React.RefObject<HTMLDivElement | null>,
  yearSheetOpenRef: React.RefObject<boolean>,
  onStuckChange: (nextStuck: boolean) => void
): (() => void) | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }
  let pendingFrame = false;
  let rafId: number | null = null;

  const updateStuck = (): void => {
    pendingFrame = false;
    rafId = null;
    if (yearSheetOpenRef.current || document.body.style.position === 'fixed') {
      return;
    }
    const sentinel = scrubberSentinelRef.current;
    const wrap = scrubberWrapRef.current;
    if (!sentinel || !wrap) {
      return;
    }
    if (window.scrollY <= 0) {
      onStuckChange(false);
      return;
    }
    const computedTop =
      typeof window.getComputedStyle === 'function'
        ? Number.parseFloat(window.getComputedStyle(wrap).top)
        : 0;
    const stickyTop = Number.isFinite(computedTop) ? computedTop : 0;
    const nextStuck = sentinel.getBoundingClientRect().top <= stickyTop + 2;
    onStuckChange(nextStuck);
  };

  const scheduleUpdate = (): void => {
    if (pendingFrame) {
      return;
    }
    pendingFrame = true;
    const id = window.requestAnimationFrame(updateStuck);
    if (pendingFrame) {
      rafId = id;
    }
  };

  onStuckChange(false);
  window.addEventListener('scroll', scheduleUpdate, { passive: true });
  window.addEventListener('resize', scheduleUpdate, { passive: true });
  return (): void => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
    }
    window.removeEventListener('scroll', scheduleUpdate);
    window.removeEventListener('resize', scheduleUpdate);
  };
}
