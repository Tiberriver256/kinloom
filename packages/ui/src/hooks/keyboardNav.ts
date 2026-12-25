import type React from 'react';
import { useCallback, useEffect, useRef } from 'react';
import { prefersReducedMotion, scrollBehaviorForMotion } from '../browser/motion.js';

export { prefersReducedMotion, scrollBehaviorForMotion };

/**
 * Safely moves DOM focus to a connected target element without triggering an abrupt scroll jump.
 */
export function focusTargetElement(element: HTMLElement | null | undefined): boolean {
  if (!element?.isConnected || typeof element.focus !== 'function') {
    return false;
  }
  try {
    element.focus({ preventScroll: true });
  } catch {
    element.focus();
  }
  return true;
}

export type FocusTargetCandidate =
  | HTMLElement
  | null
  | undefined
  | React.RefObject<HTMLElement | null>
  | (() => HTMLElement | null | undefined);

export interface UseFocusTransitionResult {
  readonly requestFocus: (targets: readonly FocusTargetCandidate[]) => void;
  readonly clearPendingFocus: () => void;
}

function resolveFocusCandidate(candidate: FocusTargetCandidate): HTMLElement | null | undefined {
  if (typeof candidate === 'function') {
    return candidate();
  }
  if (candidate !== null && candidate !== undefined && 'current' in candidate) {
    return candidate.current;
  }
  return candidate;
}

function isFocusableCandidate(element: HTMLElement | null | undefined): element is HTMLElement {
  if (!element?.isConnected) {
    return false;
  }
  if (element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true') {
    return false;
  }
  return true;
}

/**
 * Resolves the first connected, non-disabled element from an ordered candidate list
 * and moves DOM focus to it via `focusTargetElement`.
 */
export function focusFirstAvailableTarget(targets: readonly FocusTargetCandidate[]): boolean {
  for (const candidate of targets) {
    const element = resolveFocusCandidate(candidate);
    if (isFocusableCandidate(element) && focusTargetElement(element)) {
      return true;
    }
  }
  return false;
}

/**
 * Defers a focus transition to the commit effect after a state change mounts or
 * unmounts interactive controls, preventing focus from dropping to `document.body`.
 * Stores the pending ordered candidate list in a ref and resolves the first
 * connected, enabled element in a single `useEffect`.
 */
export function useFocusTransition(): UseFocusTransitionResult {
  const pendingTargetsRef = useRef<readonly FocusTargetCandidate[] | null>(null);

  const requestFocus = useCallback((targets: readonly FocusTargetCandidate[]): void => {
    pendingTargetsRef.current = targets;
  }, []);

  const clearPendingFocus = useCallback((): void => {
    pendingTargetsRef.current = null;
  }, []);

  useEffect(() => {
    const targets = pendingTargetsRef.current;
    if (!targets) {
      return;
    }
    pendingTargetsRef.current = null;
    focusFirstAvailableTarget(targets);
  });

  return { requestFocus, clearPendingFocus };
}

export type RovingOrientation = 'horizontal' | 'vertical' | 'both';

export interface UseRovingTabIndexOptions<T extends string> {
  readonly items: readonly T[];
  readonly activeId: T;
  readonly onSelect: (next: T) => void;
  readonly orientation?: RovingOrientation | undefined;
  readonly isDisabled?: ((item: T, index: number) => boolean) | undefined;
  readonly disabled?: boolean | undefined;
}

export interface UseRovingTabIndexResult<T extends string> {
  readonly getTabIndex: (item: T) => 0 | -1;
  readonly setItemRef: (item: T) => (element: HTMLElement | null) => void;
  readonly onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
}

function findEnabledIndex<T extends string>(
  items: readonly T[],
  startIndex: number,
  step: 1 | -1,
  isDisabled?: (item: T, index: number) => boolean
): number | null {
  const count = items.length;
  for (let offset = 1; offset <= count; offset += 1) {
    const candidate = (startIndex + step * offset + count) % count;
    const item = items[candidate];
    if (item !== undefined && !isDisabled?.(item, candidate)) {
      return candidate;
    }
  }
  return null;
}

function findBoundaryEnabledIndex<T extends string>(
  items: readonly T[],
  fromEnd: boolean,
  isDisabled?: (item: T, index: number) => boolean
): number | null {
  const count = items.length;
  if (fromEnd) {
    for (let idx = count - 1; idx >= 0; idx -= 1) {
      const item = items[idx];
      if (item !== undefined && !isDisabled?.(item, idx)) {
        return idx;
      }
    }
    return null;
  }
  for (let idx = 0; idx < count; idx += 1) {
    const item = items[idx];
    if (item !== undefined && !isDisabled?.(item, idx)) {
      return idx;
    }
  }
  return null;
}

/**
 * Shared WAI-ARIA roving tabindex hook for composite widgets (tablist, radiogroup, toolbar).
 * Supports horizontal, vertical, or both arrow axes, Home/End, disabled-item skipping,
 * and automatic focus movement to the newly selected item.
 */
export function useRovingTabIndex<T extends string>({
  items,
  activeId,
  onSelect,
  orientation = 'horizontal',
  isDisabled,
  disabled = false,
}: UseRovingTabIndexOptions<T>): UseRovingTabIndexResult<T> {
  const itemRefs = useRef<Map<T, HTMLElement>>(new Map());

  const activeIndex = items.indexOf(activeId);
  const resolvedTabbableIndex =
    activeIndex >= 0 && !isDisabled?.(activeId, activeIndex)
      ? activeIndex
      : findBoundaryEnabledIndex(items, false, isDisabled);

  const getTabIndex = useCallback(
    (item: T): 0 | -1 => {
      if (resolvedTabbableIndex === null) {
        return -1;
      }
      return items[resolvedTabbableIndex] === item ? 0 : -1;
    },
    [items, resolvedTabbableIndex]
  );

  const setItemRef = useCallback(
    (item: T) =>
      (element: HTMLElement | null): void => {
        if (element) {
          itemRefs.current.set(item, element);
        } else {
          itemRefs.current.delete(item);
        }
      },
    []
  );

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>): void => {
      if (disabled || items.length === 0) {
        return;
      }

      const allowHorizontal = orientation === 'horizontal' || orientation === 'both';
      const allowVertical = orientation === 'vertical' || orientation === 'both';
      const currentIdx = activeIndex >= 0 ? activeIndex : 0;

      let nextIdx: number | null = null;
      if ((allowHorizontal && event.key === 'ArrowRight') || (allowVertical && event.key === 'ArrowDown')) {
        nextIdx = findEnabledIndex(items, currentIdx, 1, isDisabled);
      } else if (
        (allowHorizontal && event.key === 'ArrowLeft') ||
        (allowVertical && event.key === 'ArrowUp')
      ) {
        nextIdx = findEnabledIndex(items, currentIdx, -1, isDisabled);
      } else if (event.key === 'Home') {
        nextIdx = findBoundaryEnabledIndex(items, false, isDisabled);
      } else if (event.key === 'End') {
        nextIdx = findBoundaryEnabledIndex(items, true, isDisabled);
      } else {
        return;
      }

      if (nextIdx === null) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      const nextItem = items[nextIdx];
      if (nextItem !== undefined) {
        onSelect(nextItem);
        itemRefs.current.get(nextItem)?.focus();
      }
    },
    [activeIndex, disabled, isDisabled, items, onSelect, orientation]
  );

  return { getTabIndex, setItemRef, onKeyDown };
}

/**
 * Shared WAI-ARIA tablist keyboard navigation (ArrowRight, ArrowLeft, Home, End).
 * Selects the target tab and moves DOM focus to the corresponding `[role="tab"]` button.
 */
export function handleTablistKeyDown<T extends string>(
  event: React.KeyboardEvent<HTMLElement>,
  items: readonly T[],
  active: T,
  onSelect: (next: T) => void
): void {
  if (items.length === 0) {
    return;
  }
  const currentIdx = Math.max(0, items.indexOf(active));
  let nextIdx: number | null = null;

  if (event.key === 'ArrowRight') {
    nextIdx = (currentIdx + 1) % items.length;
  } else if (event.key === 'ArrowLeft') {
    nextIdx = (currentIdx - 1 + items.length) % items.length;
  } else if (event.key === 'Home') {
    nextIdx = 0;
  } else if (event.key === 'End') {
    nextIdx = items.length - 1;
  }

  if (nextIdx === null) {
    return;
  }

  event.preventDefault();
  event.stopPropagation();
  const nextItem = items[nextIdx];
  if (nextItem !== undefined) onSelect(nextItem);

  const tabs = event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]');
  tabs[nextIdx]?.focus();
}
