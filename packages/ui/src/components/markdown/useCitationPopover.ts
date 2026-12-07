import type { MediaItem, SourceRecord } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import {
  isNonMousePointerType,
  isWithinPointerWindow,
  RECENT_POINTER_DOWN_WINDOW_MS,
  RECENT_TOUCH_WINDOW_MS,
  supportsFinePointerHover,
} from '../../browser/pointerModality.js';
import type { InlineCitationPayload } from './archivalInlineRenderer.js';

const POPOVER_CLOSE_DELAY_MS = 150;

export interface ActiveCitationPopover {
  occurrenceKey: string;
  footnoteNumber: number;
  source: SourceRecord;
  media: MediaItem | null;
  mediaUrl: string | null;
  anchorEl: HTMLButtonElement;
  triggerMode: 'hover' | 'focus' | 'pinned';
}

export interface CitationPopoverController {
  popoverId: string;
  popoverRef: React.RefObject<HTMLDivElement | null>;
  activePopover: ActiveCitationPopover | null;
  clearCloseTimer: () => void;
  closePopover: () => void;
  scheduleClose: (expectedKey?: string) => void;
  handleTriggerTouchInteraction: () => void;
  handleTriggerPointerDown: (pointerType?: string) => void;
  handleTriggerPointerCancel: () => void;
  handleTriggerHover: (payload: InlineCitationPayload, anchorEl: HTMLButtonElement) => boolean;
  handleTriggerLeave: (occurrenceKey: string) => boolean;
  handleTriggerFocus: (payload: InlineCitationPayload, anchorEl: HTMLButtonElement) => boolean;
  handleTriggerBlur: (event: React.FocusEvent<HTMLButtonElement>) => void;
  handlePopoverBlur: (event: React.FocusEvent<HTMLElement>) => void;
  handleTriggerClick: (payload: InlineCitationPayload, anchorEl: HTMLButtonElement) => void;
}

export function useCitationPopover(): CitationPopoverController {
  const popoverId = useId();
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const lastTouchAtRef = useRef<number>(0);
  const lastPointerDownAtRef = useRef<number>(0);
  const [activePopover, setActivePopover] = useState<ActiveCitationPopover | null>(null);
  const isOpen = activePopover !== null;

  const canUseHoverPreview = useCallback(
    () =>
      supportsFinePointerHover() && !isWithinPointerWindow(lastTouchAtRef.current, RECENT_TOUCH_WINDOW_MS),
    []
  );

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const closePopover = useCallback(() => {
    clearCloseTimer();
    setActivePopover(null);
  }, [clearCloseTimer]);

  const scheduleClose = useCallback(
    (expectedKey?: string) => {
      clearCloseTimer();
      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null;
        setActivePopover((prev) => {
          if (!prev || prev.triggerMode === 'pinned') {
            return prev;
          }
          if (expectedKey && prev.occurrenceKey !== expectedKey) {
            return prev;
          }
          return null;
        });
      }, POPOVER_CLOSE_DELAY_MS);
    },
    [clearCloseTimer]
  );

  useEffect(() => clearCloseTimer, [clearCloseTimer]);

  const handleEscapeKeyDown = useEffectEvent((event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !activePopover) {
      return;
    }
    const focusWasInside = Boolean(
      popoverRef.current && document.activeElement && popoverRef.current.contains(document.activeElement)
    );
    const anchor = activePopover.anchorEl;
    closePopover();
    if (focusWasInside) {
      anchor.focus();
    }
  });

  const handleOutsidePointerDown = useEffectEvent((event: Event): void => {
    if (!activePopover) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Node)) {
      return;
    }
    if (activePopover.anchorEl.contains(target)) {
      return;
    }
    if (popoverRef.current?.contains(target)) {
      return;
    }
    closePopover();
  });

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      handleEscapeKeyDown(event);
    };
    const onOutsidePointerDown = (event: Event): void => {
      handleOutsidePointerDown(event);
    };

    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onOutsidePointerDown);
    document.addEventListener('mousedown', onOutsidePointerDown);
    return (): void => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onOutsidePointerDown);
      document.removeEventListener('mousedown', onOutsidePointerDown);
    };
  }, [isOpen]);

  const handleTriggerTouchInteraction = useCallback(() => {
    lastTouchAtRef.current = Date.now();
  }, []);

  const handleTriggerPointerDown = useCallback((pointerType?: string) => {
    const now = Date.now();
    lastPointerDownAtRef.current = now;
    if (isNonMousePointerType(pointerType)) {
      lastTouchAtRef.current = now;
    }
  }, []);

  const handleTriggerPointerCancel = useCallback(() => {
    lastPointerDownAtRef.current = 0;
  }, []);

  const handleTriggerHover = useCallback(
    (payload: InlineCitationPayload, anchorEl: HTMLButtonElement): boolean => {
      if (!canUseHoverPreview()) {
        return false;
      }
      clearCloseTimer();
      setActivePopover((prev) => ({
        ...payload,
        anchorEl,
        triggerMode:
          prev && prev.occurrenceKey === payload.occurrenceKey && prev.triggerMode === 'pinned'
            ? 'pinned'
            : 'hover',
      }));
      return true;
    },
    [canUseHoverPreview, clearCloseTimer]
  );

  const handleTriggerLeave = useCallback(
    (occurrenceKey: string): boolean => {
      if (!canUseHoverPreview()) {
        return false;
      }
      scheduleClose(occurrenceKey);
      return true;
    },
    [canUseHoverPreview, scheduleClose]
  );

  const handleTriggerFocus = useCallback(
    (payload: InlineCitationPayload, anchorEl: HTMLButtonElement): boolean => {
      const now = Date.now();
      if (
        isWithinPointerWindow(lastTouchAtRef.current, RECENT_TOUCH_WINDOW_MS, now) ||
        isWithinPointerWindow(lastPointerDownAtRef.current, RECENT_POINTER_DOWN_WINDOW_MS, now)
      ) {
        return false;
      }
      clearCloseTimer();
      setActivePopover((prev) => ({
        ...payload,
        anchorEl,
        triggerMode:
          prev && prev.occurrenceKey === payload.occurrenceKey && prev.triggerMode === 'pinned'
            ? 'pinned'
            : 'focus',
      }));
      return true;
    },
    [clearCloseTimer]
  );

  const handleFocusLeavingSurface = useCallback(
    (relatedTarget: EventTarget | null) => {
      if (relatedTarget instanceof Node) {
        if (popoverRef.current?.contains(relatedTarget)) {
          return;
        }
        if (activePopover?.anchorEl.contains(relatedTarget)) {
          return;
        }
      }
      setActivePopover((prev) => (prev && prev.triggerMode === 'focus' ? null : prev));
    },
    [activePopover]
  );

  const handleTriggerBlur = useCallback(
    (event: React.FocusEvent<HTMLButtonElement>) => {
      lastPointerDownAtRef.current = 0;
      handleFocusLeavingSurface(event.relatedTarget);
    },
    [handleFocusLeavingSurface]
  );

  const handlePopoverBlur = useCallback(
    (event: React.FocusEvent<HTMLElement>) => {
      handleFocusLeavingSurface(event.relatedTarget);
    },
    [handleFocusLeavingSurface]
  );

  const handleTriggerClick = useCallback(
    (payload: InlineCitationPayload, anchorEl: HTMLButtonElement) => {
      lastPointerDownAtRef.current = 0;
      clearCloseTimer();
      setActivePopover((prev) => {
        if (prev && prev.occurrenceKey === payload.occurrenceKey && prev.triggerMode === 'pinned') {
          return null;
        }
        return {
          ...payload,
          anchorEl,
          triggerMode: 'pinned',
        };
      });
    },
    [clearCloseTimer]
  );

  return {
    popoverId,
    popoverRef,
    activePopover,
    clearCloseTimer,
    closePopover,
    scheduleClose,
    handleTriggerTouchInteraction,
    handleTriggerPointerDown,
    handleTriggerPointerCancel,
    handleTriggerHover,
    handleTriggerLeave,
    handleTriggerFocus,
    handleTriggerBlur,
    handlePopoverBlur,
    handleTriggerClick,
  };
}
