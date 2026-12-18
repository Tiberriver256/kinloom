import { type HighlightSpanInput, resolveHighlightSegments } from '@kinloom/core';
import type React from 'react';
import { useEffect, useMemo } from 'react';
import { cx } from '../../lib/cx.js';
import {
  AnnotatedFieldContext,
  type AnnotatedFieldContextValue,
  useOptionalDiscussionMode,
} from './DiscussionModeContext.js';
import styles from './Discussions.module.css';

export interface RenderHighlightedTextOptions {
  readonly text: string;
  readonly spans: readonly HighlightSpanInput[];
  readonly keyPrefix: string;
  readonly activeThreadId: string | null;
  readonly hoveredThreadId: string | null;
  readonly insideInteractive?: boolean | undefined;
  readonly onSelectThread: (threadId: string) => void;
  readonly onHoverThread: (threadId: string | null) => void;
}

/**
 * Pure React segment renderer backed by `@kinloom/core`'s `resolveHighlightSegments`.
 * Never mutates DOM Ranges and avoids nesting `<button>` inside interactive parents (`<a>`).
 */
export function renderHighlightedTextNodes(options: RenderHighlightedTextOptions): React.ReactNode[] {
  const {
    text,
    spans,
    keyPrefix,
    activeThreadId,
    hoveredThreadId,
    insideInteractive = false,
    onSelectThread,
    onHoverThread,
  } = options;

  if (!text) {
    return [];
  }
  if (spans.length === 0) {
    return [text];
  }

  const segments = resolveHighlightSegments(text, spans);
  return segments.map((seg) => {
    const segKey = `${keyPrefix}-${seg.start}-${seg.end}`;
    if (seg.primaryThreadId === null) {
      return <span key={segKey}>{seg.text}</span>;
    }
    const threadId = seg.primaryThreadId;
    const isActive =
      (activeThreadId !== null && seg.threadIds.includes(activeThreadId)) ||
      (hoveredThreadId !== null && seg.threadIds.includes(hoveredThreadId));
    const markClass = cx(
      styles,
      `discussion-mark${seg.hasResearchRequest ? ' discussion-mark-research' : ''}${isActive ? ' discussion-mark-active' : ''}`
    );

    if (insideInteractive) {
      return (
        <mark
          key={segKey}
          className={markClass}
          data-discussion-thread-id={threadId}
          data-discussion-active={isActive ? 'true' : 'false'}
        >
          {seg.text}
        </mark>
      );
    }

    return (
      <mark
        key={segKey}
        className={markClass}
        data-discussion-thread-id={threadId}
        data-discussion-active={isActive ? 'true' : 'false'}
      >
        <button
          type="button"
          className={cx(styles, 'discussion-mark-btn')}
          aria-pressed={activeThreadId !== null && seg.threadIds.includes(activeThreadId)}
          onMouseEnter={() => {
            onHoverThread(threadId);
          }}
          onMouseLeave={() => {
            onHoverThread(null);
          }}
          onClick={(event) => {
            event.stopPropagation();
            onSelectThread(threadId);
          }}
        >
          {seg.text}
        </button>
      </mark>
    );
  });
}

export interface AnnotatedTextRegionProps {
  /** Stable field key used in W3C TextQuoteAnchor (e.g. `narrative.nar_1` or `timeline.ev_1`). */
  readonly field: string;
  /** Canonical plain text matching the visible prose inside this region. */
  readonly text: string;
  /** Human-readable section name used for keyboard-only commenting accessibility. */
  readonly sectionLabel: string;
  /** Optional rich child content (such as `<ArchivalMarkdown />`). When omitted, renders `text` directly. */
  readonly children?: React.ReactNode | undefined;
  readonly className?: string | undefined;
  /** Render inline wrapper tag when wrapping plain text (defaults to `div`). */
  readonly as?: 'div' | 'p' | undefined;
}

export const AnnotatedTextRegion: React.FC<AnnotatedTextRegionProps> = ({
  field,
  text,
  sectionLabel,
  children,
  className,
  as = 'div',
}) => {
  const discussion = useOptionalDiscussionMode();
  const isAvailable = discussion?.isAvailable ?? false;
  const isDiscussionMode = discussion?.isDiscussionMode ?? false;
  const registerFieldText = discussion?.registerFieldText;
  const unregisterFieldText = discussion?.unregisterFieldText;

  useEffect(() => {
    if (!isAvailable || !registerFieldText || !unregisterFieldText) {
      return undefined;
    }
    registerFieldText(field, text);
    return () => {
      unregisterFieldText(field);
    };
  }, [field, isAvailable, registerFieldText, text, unregisterFieldText]);

  const fieldSpans = useMemo<readonly HighlightSpanInput[]>(() => {
    if (!discussion || !isDiscussionMode) {
      return [];
    }
    return discussion.getSpansForField(field);
  }, [discussion, field, isDiscussionMode]);

  const fieldContextValue = useMemo<AnnotatedFieldContextValue | null>(() => {
    if (!discussion || !isDiscussionMode) {
      return null;
    }
    return {
      field,
      spans: fieldSpans,
      activeThreadId: discussion.activeThreadId,
      hoveredThreadId: discussion.hoveredThreadId,
      onSelectThread: discussion.selectThread,
      onHoverThread: discussion.setHoveredThreadId,
    };
  }, [discussion, field, fieldSpans, isDiscussionMode]);

  // Reading Mode (default) or static archive: render completely untouched content with zero extra chrome.
  if (!discussion || !isDiscussionMode) {
    if (children !== undefined) {
      return <>{children}</>;
    }
    if (as === 'p') {
      return <p className={className}>{text}</p>;
    }
    return <div className={className}>{text}</div>;
  }

  const renderedContent =
    children !== undefined ? (
      <AnnotatedFieldContext.Provider value={fieldContextValue}>{children}</AnnotatedFieldContext.Provider>
    ) : as === 'p' ? (
      <p className={className} data-discussion-block="true">
        {renderHighlightedTextNodes({
          text,
          spans: fieldSpans,
          keyPrefix: field,
          activeThreadId: discussion.activeThreadId,
          hoveredThreadId: discussion.hoveredThreadId,
          onSelectThread: discussion.selectThread,
          onHoverThread: discussion.setHoveredThreadId,
        })}
      </p>
    ) : (
      <div className={className} data-discussion-block="true">
        {renderHighlightedTextNodes({
          text,
          spans: fieldSpans,
          keyPrefix: field,
          activeThreadId: discussion.activeThreadId,
          hoveredThreadId: discussion.hoveredThreadId,
          onSelectThread: discussion.selectThread,
          onHoverThread: discussion.setHoveredThreadId,
        })}
      </div>
    );

  return (
    <div className={cx(styles, 'annotated-region')} data-discussion-field={field}>
      {renderedContent}
      {discussion.permissions.canContribute && (
        <div className={cx(styles, 'annotated-region-toolbar')} data-discussion-ignore="true">
          <button
            type="button"
            className={cx(styles, 'discussion-section-comment-btn')}
            aria-label={`Comment on section: ${sectionLabel}`}
            onClick={(event) => {
              event.stopPropagation();
              discussion.openSectionDraft(field, sectionLabel, 'comment');
            }}
          >
            Comment on section
          </button>
        </div>
      )}
    </div>
  );
};
