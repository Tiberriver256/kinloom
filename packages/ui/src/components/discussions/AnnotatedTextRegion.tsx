import { type HighlightSpanInput, resolveHighlightSegments } from '@kinloom/core';
import type React from 'react';
import { useEffect, useMemo } from 'react';
import { cx } from '../../lib/cx.js';
import {
  AnnotatedFieldContext,
  type AnnotatedFieldContextValue,
  useHoveredThreadId,
  useOptionalDiscussionMode,
} from './DiscussionModeContext.js';
import styles from './Discussions.module.css';

export interface RenderHighlightedTextOptions {
  readonly text: string;
  readonly spans: readonly HighlightSpanInput[];
  readonly keyPrefix: string;
  readonly activeThreadId: string | null;
  readonly hoveredThreadId?: string | null | undefined;
  readonly insideInteractive?: boolean | undefined;
  readonly onSelectThread: (threadId: string) => void;
  readonly onHoverThread: (threadId: string | null) => void;
}

interface HighlightedSegmentMarkProps {
  readonly text: string;
  readonly threadId: string;
  readonly threadIds: readonly string[];
  readonly hasResearchRequest: boolean;
  readonly activeThreadId: string | null;
  readonly hoveredThreadIdOverride?: string | null | undefined;
  readonly insideInteractive: boolean;
  readonly onSelectThread: (threadId: string) => void;
  readonly onHoverThread: (threadId: string | null) => void;
}

const HighlightedSegmentMark: React.FC<HighlightedSegmentMarkProps> = ({
  text,
  threadId,
  threadIds,
  hasResearchRequest,
  activeThreadId,
  hoveredThreadIdOverride,
  insideInteractive,
  onSelectThread,
  onHoverThread,
}) => {
  const contextHoveredThreadId = useHoveredThreadId();
  const effectiveHoveredThreadId =
    hoveredThreadIdOverride !== undefined ? hoveredThreadIdOverride : contextHoveredThreadId;
  const isSelected = activeThreadId !== null && threadIds.includes(activeThreadId);
  const isActive =
    isSelected || (effectiveHoveredThreadId !== null && threadIds.includes(effectiveHoveredThreadId));
  const markClass = cx(
    styles,
    `discussion-mark${hasResearchRequest ? ' discussion-mark-research' : ''}${isActive ? ' discussion-mark-active' : ''}`
  );

  if (insideInteractive) {
    return (
      <mark
        className={markClass}
        data-discussion-thread-id={threadId}
        data-discussion-active={isActive ? 'true' : 'false'}
      >
        {text}
      </mark>
    );
  }

  return (
    <mark
      className={markClass}
      data-discussion-thread-id={threadId}
      data-discussion-active={isActive ? 'true' : 'false'}
    >
      <button
        type="button"
        className={cx(styles, 'discussion-mark-btn')}
        aria-pressed={isSelected}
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
        {text}
      </button>
    </mark>
  );
};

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
    return (
      <HighlightedSegmentMark
        key={segKey}
        text={seg.text}
        threadId={seg.primaryThreadId}
        threadIds={seg.threadIds}
        hasResearchRequest={seg.hasResearchRequest}
        activeThreadId={activeThreadId}
        hoveredThreadIdOverride={hoveredThreadId}
        insideInteractive={insideInteractive}
        onSelectThread={onSelectThread}
        onHoverThread={onHoverThread}
      />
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
  readonly as?: 'div' | 'p' | 'h3' | undefined;
  /** Suppress the built-in "Comment on section" button when a parent renders it outside a clipped preview. */
  readonly hideSectionButton?: boolean | undefined;
}

export const AnnotatedTextRegion: React.FC<AnnotatedTextRegionProps> = ({
  field,
  text,
  sectionLabel,
  children,
  className,
  as = 'div',
  hideSectionButton = false,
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
      onSelectThread: (threadId: string) => {
        discussion.selectThread(threadId, { openMobileSheet: true });
      },
      onHoverThread: discussion.setHoveredThreadId,
    };
  }, [discussion, field, fieldSpans, isDiscussionMode]);

  const Tag = as;

  // Reading Mode (default) or static archive: render completely untouched content with zero extra chrome.
  if (!discussion || !isDiscussionMode) {
    if (children !== undefined) {
      return <>{children}</>;
    }
    return <Tag className={className}>{text}</Tag>;
  }

  const handleSelectMarkThread = (threadId: string): void => {
    discussion.selectThread(threadId, { openMobileSheet: true });
  };

  const renderedContent =
    children !== undefined ? (
      <AnnotatedFieldContext.Provider value={fieldContextValue}>{children}</AnnotatedFieldContext.Provider>
    ) : (
      <Tag className={className} data-discussion-block="true">
        {renderHighlightedTextNodes({
          text,
          spans: fieldSpans,
          keyPrefix: field,
          activeThreadId: discussion.activeThreadId,
          onSelectThread: handleSelectMarkThread,
          onHoverThread: discussion.setHoveredThreadId,
        })}
      </Tag>
    );

  return (
    <div className={cx(styles, 'annotated-region')} data-discussion-field={field}>
      {renderedContent}
      {!hideSectionButton && discussion.permissions.canContribute && (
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
