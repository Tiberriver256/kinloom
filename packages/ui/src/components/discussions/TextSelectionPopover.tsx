import { buildTextQuoteAnchor, type DiscussionThreadKind, type TextQuoteAnchor } from '@kinloom/core';
import type React from 'react';
import { useEffect, useEffectEvent, useState } from 'react';
import { cx } from '../../lib/cx.js';
import { clampSelectionPopoverPosition } from '../../lib/discussionModel.js';
import { useOptionalDiscussionMode } from './DiscussionModeContext.js';
import styles from './Discussions.module.css';

interface ActiveSelectionState {
  readonly anchor: TextQuoteAnchor;
  readonly left: number;
  readonly top: number;
}

const POPOVER_ESTIMATED_SIZE = { width: 296, height: 48 } as const;

function measureStickyTopInset(): number {
  if (typeof document === 'undefined') {
    return 10;
  }
  const topBar = document.querySelector<HTMLElement>('header');
  if (!topBar) {
    return 10;
  }
  const rect = topBar.getBoundingClientRect();
  if (rect.height <= 0 || rect.bottom <= 0) {
    return 10;
  }
  return Math.max(10, Math.ceil(rect.bottom) + 8);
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

export const TextSelectionPopover: React.FC = () => {
  const discussion = useOptionalDiscussionMode();
  const [selectionState, setSelectionState] = useState<ActiveSelectionState | null>(null);

  const isEnabled = Boolean(
    discussion &&
      discussion.isAvailable &&
      discussion.isDiscussionMode &&
      discussion.permissions.canContribute
  );

  const inspectSelection = useEffectEvent(() => {
    if (!isEnabled || !discussion || typeof window === 'undefined') {
      setSelectionState(null);
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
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
      setSelectionState(null);
      return;
    }
    const field = regionEl.getAttribute('data-discussion-field');
    if (!field) {
      setSelectionState(null);
      return;
    }

    const extracted = extractSelectionOffsetsInRegion(regionEl, range);
    if (!extracted) {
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
      setSelectionState(null);
      return;
    }

    const rect = range.getBoundingClientRect();
    const fallbackRect = rect.width > 0 || rect.height > 0 ? rect : regionEl.getBoundingClientRect();
    const viewportHeight = window.innerHeight || 768;
    const topInset = measureStickyTopInset();
    if (fallbackRect.bottom < topInset || fallbackRect.top > viewportHeight) {
      setSelectionState(null);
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
        width: window.innerWidth || 1024,
        height: viewportHeight,
      },
      POPOVER_ESTIMATED_SIZE,
      10,
      topInset
    );
    setSelectionState({ anchor, left: coords.left, top: coords.top });
  });

  useEffect(() => {
    if (!isEnabled || typeof document === 'undefined') {
      setSelectionState(null);
      return undefined;
    }

    const handleSelectionEvent = (): void => {
      inspectSelection();
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setSelectionState(null);
      }
    };

    document.addEventListener('mouseup', handleSelectionEvent);
    document.addEventListener('keyup', handleSelectionEvent);
    document.addEventListener('selectionchange', handleSelectionEvent);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleSelectionEvent, { passive: true });
    return () => {
      document.removeEventListener('mouseup', handleSelectionEvent);
      document.removeEventListener('keyup', handleSelectionEvent);
      document.removeEventListener('selectionchange', handleSelectionEvent);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleSelectionEvent);
    };
  }, [isEnabled]);

  if (!isEnabled || !discussion || !selectionState) {
    return null;
  }

  const handleChooseKind = (kind: DiscussionThreadKind): void => {
    discussion.openDraftForAnchor({
      anchor: selectionState.anchor,
      threadKind: kind,
    });
    setSelectionState(null);
    window.getSelection()?.removeAllRanges();
  };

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
