import { buildTextQuoteAnchor, type DiscussionThreadKind, type TextQuoteAnchor } from '@kinloom/core';
import type React from 'react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { cx } from '../../lib/cx.js';
import {
  clampSelectionPopoverPosition,
  type MobileDockedPlacement,
  resolveMobileDockedSelectionPlacement,
} from '../../lib/discussionModel.js';
import { useOptionalDiscussionMode } from './DiscussionModeContext.js';
import styles from './Discussions.module.css';

type ActiveSelectionState =
  | {
      readonly mode: 'floating';
      readonly anchor: TextQuoteAnchor;
      readonly left: number;
      readonly top: number;
    }
  | {
      readonly mode: 'docked';
      readonly anchor: TextQuoteAnchor;
      readonly placement: MobileDockedPlacement;
    };

const POPOVER_ESTIMATED_SIZE = { width: 296, height: 48 } as const;
const DOCKED_BAR_ESTIMATED_HEIGHT = 124;
const MOBILE_DOCK_MAX_WIDTH = 960;

function isTouchOrCompactSelectionViewport(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  if (window.innerWidth <= MOBILE_DOCK_MAX_WIDTH) {
    return true;
  }
  if (typeof window.matchMedia === 'function') {
    if (window.matchMedia('(pointer: coarse)').matches || window.matchMedia('(hover: none)').matches) {
      return true;
    }
  }
  return false;
}

function measureStickyHeaderBottom(): number {
  if (typeof document === 'undefined') {
    return 0;
  }
  const topBar = document.querySelector<HTMLElement>('header');
  if (!topBar || topBar.getAttribute('data-hidden') === 'true') {
    return 0;
  }
  const rect = topBar.getBoundingClientRect();
  if (rect.height <= 0 || rect.bottom <= 0) {
    return 0;
  }
  return Math.ceil(rect.bottom);
}

function measureStickyTopInset(): number {
  const bottom = measureStickyHeaderBottom();
  return bottom > 0 ? Math.max(10, bottom + 8) : 10;
}

function isInsideIgnoredNode(node: Node, regionEl: HTMLElement): boolean {
  let current: Node | null = node.nodeType === Node.ELEMENT_NODE ? node : node.parentNode;
  while (current && current !== regionEl) {
    if (current.nodeType === Node.ELEMENT_NODE) {
      const el = current as Element;
      const tag = el.tagName.toUpperCase();
      if (el.getAttribute('data-discussion-ignore') === 'true' || tag === 'ASIDE' || tag === 'SUP') {
        return true;
      }
    }
    current = current.parentNode;
  }
  return false;
}

function findEnclosingBlock(node: Node, regionEl: HTMLElement): Element | null {
  let current: Node | null = node.nodeType === Node.ELEMENT_NODE ? node : node.parentNode;
  while (current && current !== regionEl) {
    if (
      current.nodeType === Node.ELEMENT_NODE &&
      (current as Element).getAttribute('data-discussion-block') === 'true'
    ) {
      return current as Element;
    }
    current = current.parentNode;
  }
  return null;
}

/**
 * Projects a DOM `Range` inside an `[data-discussion-field]` region onto the exact
 * canonical plain-text offsets without mutating the DOM Range.
 */
export function extractSelectionOffsetsInRegion(
  regionEl: HTMLElement,
  range: Range
): { readonly fullText: string; readonly startOffset: number; readonly endOffset: number } | null {
  if (!regionEl.contains(range.startContainer) || !regionEl.contains(range.endContainer)) {
    return null;
  }

  const walker = document.createTreeWalker(regionEl, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  let cursor = 0;
  let startOffset: number | null = null;
  let endOffset: number | null = null;
  let lastBlock: Element | null = null;
  let hasStartedText = false;

  let current = walker.nextNode();
  while (current !== null) {
    if (!isInsideIgnoredNode(current, regionEl)) {
      const block = findEnclosingBlock(current, regionEl);
      if (hasStartedText && block !== null && lastBlock !== null && block !== lastBlock) {
        parts.push('\n');
        cursor += 1;
      }
      const value = current.nodeValue ?? '';
      if (current === range.startContainer) {
        startOffset = cursor + range.startOffset;
      }
      if (current === range.endContainer) {
        endOffset = cursor + range.endOffset;
      }
      parts.push(value);
      cursor += value.length;
      if (value.length > 0) {
        hasStartedText = true;
        if (block !== null) {
          lastBlock = block;
        }
      }
    }
    current = walker.nextNode();
  }

  const fullText = parts.join('');
  if (startOffset === null || endOffset === null) {
    const selectedText = range.toString().trim();
    if (!selectedText) {
      return null;
    }
    const idx = fullText.indexOf(selectedText);
    if (idx === -1) {
      return null;
    }
    return { fullText, startOffset: idx, endOffset: idx + selectedText.length };
  }

  const normalizedStart = Math.min(startOffset, endOffset);
  const normalizedEnd = Math.max(startOffset, endOffset);
  if (normalizedStart >= normalizedEnd) {
    return null;
  }
  return { fullText, startOffset: normalizedStart, endOffset: normalizedEnd };
}

function truncateExcerpt(exact: string, maxChars = 72): string {
  const compact = exact.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxChars) {
    return compact;
  }
  return `${compact.slice(0, maxChars - 1).trimEnd()}…`;
}

interface DockedSelectionBarProps {
  readonly exact: string;
  readonly placement: MobileDockedPlacement;
  readonly onDismiss: () => void;
  readonly onChooseKind: (kind: DiscussionThreadKind) => void;
  readonly onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void;
  readonly onPointerRelease: () => void;
}

const DockedSelectionBar: React.FC<DockedSelectionBarProps> = ({
  exact,
  placement,
  onDismiss,
  onChooseKind,
  onPointerDown,
  onPointerRelease,
}) => {
  const dockStyle: React.CSSProperties =
    placement.dock === 'top'
      ? { top: `${placement.topPx ?? 8}px`, bottom: 'auto' }
      : { bottom: `${placement.bottomPx ?? 84}px`, top: 'auto' };
  return (
    <div
      role="toolbar"
      aria-label="Annotate selected text"
      className={cx(styles, 'selection-docked-bar')}
      style={dockStyle}
      data-discussion-ignore="true"
      data-selection-dock={placement.dock}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerRelease}
      onPointerCancel={onPointerRelease}
    >
      <div className={cx(styles, 'selection-docked-head')}>
        <span className={cx(styles, 'selection-docked-excerpt')}>“{truncateExcerpt(exact)}”</span>
        <button
          type="button"
          className={cx(styles, 'selection-docked-close-btn')}
          aria-label="Dismiss selection actions"
          onClick={onDismiss}
        >
          ×
        </button>
      </div>
      <div className={cx(styles, 'selection-docked-actions')}>
        <button
          type="button"
          className={cx(styles, 'discussion-popover-btn selection-docked-action-btn')}
          onClick={() => {
            onChooseKind('comment');
          }}
        >
          Add Comment
        </button>
        <button
          type="button"
          className={cx(
            styles,
            'discussion-popover-btn discussion-popover-btn-research selection-docked-action-btn'
          )}
          onClick={() => {
            onChooseKind('research_request');
          }}
        >
          Ask a Researcher
        </button>
      </div>
    </div>
  );
};

export const TextSelectionPopover: React.FC = () => {
  const discussion = useOptionalDiscussionMode();
  const [selectionState, setSelectionState] = useState<ActiveSelectionState | null>(null);
  const toolbarInteractingRef = useRef(false);
  const capturedAnchorRef = useRef<TextQuoteAnchor | null>(null);

  const isEnabled = Boolean(
    discussion &&
      discussion.isAvailable &&
      discussion.isDiscussionMode &&
      discussion.permissions.canContribute
  );

  const inspectSelection = useEffectEvent(() => {
    if (!isEnabled || !discussion || typeof window === 'undefined') {
      capturedAnchorRef.current = null;
      setSelectionState(null);
      return;
    }
    if (toolbarInteractingRef.current) {
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      capturedAnchorRef.current = null;
      setSelectionState(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const startEl =
      range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (range.startContainer as Element)
        : range.startContainer.parentElement;
    const endEl =
      range.endContainer.nodeType === Node.ELEMENT_NODE
        ? (range.endContainer as Element)
        : range.endContainer.parentElement;
    const regionEl = startEl?.closest<HTMLElement>('[data-discussion-field]') ?? null;
    const endRegionEl = endEl?.closest<HTMLElement>('[data-discussion-field]') ?? null;
    if (!regionEl || regionEl !== endRegionEl) {
      capturedAnchorRef.current = null;
      setSelectionState(null);
      return;
    }
    const field = regionEl.getAttribute('data-discussion-field');
    if (!field) {
      capturedAnchorRef.current = null;
      setSelectionState(null);
      return;
    }

    const extracted = extractSelectionOffsetsInRegion(regionEl, range);
    if (!extracted) {
      capturedAnchorRef.current = null;
      setSelectionState(null);
      return;
    }

    const anchor = buildTextQuoteAnchor({
      field,
      fullText: extracted.fullText,
      startOffset: extracted.startOffset,
      endOffset: extracted.endOffset,
      revisionId: discussion.currentRevisionId,
    });
    if (!anchor) {
      capturedAnchorRef.current = null;
      setSelectionState(null);
      return;
    }

    const rect = range.getBoundingClientRect();
    const fallbackRect = rect.width > 0 || rect.height > 0 ? rect : regionEl.getBoundingClientRect();
    const viewportWidth = window.innerWidth || 1024;
    const viewportHeight = window.innerHeight || 768;
    const topInset = measureStickyTopInset();
    if (fallbackRect.bottom < topInset || fallbackRect.top > viewportHeight) {
      capturedAnchorRef.current = null;
      setSelectionState(null);
      return;
    }

    capturedAnchorRef.current = anchor;

    if (isTouchOrCompactSelectionViewport()) {
      const placement = resolveMobileDockedSelectionPlacement(
        {
          left: fallbackRect.left,
          top: fallbackRect.top,
          width: fallbackRect.width,
          height: fallbackRect.height,
        },
        { width: viewportWidth, height: viewportHeight },
        measureStickyHeaderBottom(),
        DOCKED_BAR_ESTIMATED_HEIGHT
      );
      setSelectionState({ mode: 'docked', anchor, placement });
      return;
    }

    const coords = clampSelectionPopoverPosition(
      {
        left: fallbackRect.left,
        top: fallbackRect.top,
        width: fallbackRect.width,
        height: fallbackRect.height,
      },
      {
        width: viewportWidth,
        height: viewportHeight,
      },
      POPOVER_ESTIMATED_SIZE,
      10,
      topInset
    );
    setSelectionState({ mode: 'floating', anchor, left: coords.left, top: coords.top });
  });

  useEffect(() => {
    if (!isEnabled || typeof document === 'undefined') {
      capturedAnchorRef.current = null;
      setSelectionState(null);
      return undefined;
    }

    let rafId: number | null = null;
    const cancelScheduledInspect = (): void => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };
    const handleSelectionEvent = (): void => {
      cancelScheduledInspect();
      inspectSelection();
    };
    const handleViewportChange = (): void => {
      if (rafId !== null) {
        return;
      }
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        inspectSelection();
      });
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        cancelScheduledInspect();
        capturedAnchorRef.current = null;
        setSelectionState(null);
      }
    };

    document.addEventListener('mouseup', handleSelectionEvent);
    document.addEventListener('keyup', handleSelectionEvent);
    document.addEventListener('selectionchange', handleSelectionEvent);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleViewportChange, { passive: true });
    window.addEventListener('resize', handleViewportChange, { passive: true });
    inspectSelection();
    return () => {
      cancelScheduledInspect();
      document.removeEventListener('mouseup', handleSelectionEvent);
      document.removeEventListener('keyup', handleSelectionEvent);
      document.removeEventListener('selectionchange', handleSelectionEvent);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleViewportChange);
      window.removeEventListener('resize', handleViewportChange);
    };
  }, [isEnabled]);

  if (!isEnabled || !discussion || !selectionState) {
    return null;
  }

  const dismissSelection = (): void => {
    toolbarInteractingRef.current = false;
    capturedAnchorRef.current = null;
    setSelectionState(null);
    window.getSelection()?.removeAllRanges();
  };

  const handleChooseKind = (kind: DiscussionThreadKind): void => {
    const anchor = capturedAnchorRef.current ?? selectionState.anchor;
    toolbarInteractingRef.current = false;
    discussion.openDraftForAnchor({
      anchor,
      threadKind: kind,
    });
    capturedAnchorRef.current = null;
    setSelectionState(null);
    window.getSelection()?.removeAllRanges();
  };

  const handleToolbarPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    toolbarInteractingRef.current = true;
    event.preventDefault();
  };

  const handleToolbarPointerRelease = (): void => {
    window.setTimeout(() => {
      toolbarInteractingRef.current = false;
    }, 80);
  };

  if (selectionState.mode === 'docked') {
    return (
      <DockedSelectionBar
        exact={selectionState.anchor.exact}
        placement={selectionState.placement}
        onDismiss={dismissSelection}
        onChooseKind={handleChooseKind}
        onPointerDown={handleToolbarPointerDown}
        onPointerRelease={handleToolbarPointerRelease}
      />
    );
  }

  return (
    <div
      role="toolbar"
      aria-label="Annotate selected text"
      className={cx(styles, 'selection-popover')}
      style={{ left: `${selectionState.left}px`, top: `${selectionState.top}px` }}
      data-discussion-ignore="true"
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onPointerDown={handleToolbarPointerDown}
      onPointerUp={handleToolbarPointerRelease}
      onPointerCancel={handleToolbarPointerRelease}
    >
      <button
        type="button"
        className={cx(styles, 'discussion-popover-btn')}
        onClick={() => {
          handleChooseKind('comment');
        }}
      >
        Add Comment
      </button>
      <button
        type="button"
        className={cx(styles, 'discussion-popover-btn discussion-popover-btn-research')}
        onClick={() => {
          handleChooseKind('research_request');
        }}
      >
        Ask a Researcher
      </button>
    </div>
  );
};
