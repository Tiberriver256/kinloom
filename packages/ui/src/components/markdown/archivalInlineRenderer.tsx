import type { ArchiveEvent, HighlightSpanInput, MediaItem, SourceRecord } from '@kinloom/core';
import { formatPublicCitation, resolveCitationMedia } from '@kinloom/core';
import type React from 'react';
import { memo, useCallback, useSyncExternalStore } from 'react';
import { isNonMousePointerType } from '../../browser/pointerModality.js';
import { cx } from '../../lib/cx.js';
import markdownStyles from '../ArchivalMarkdown.module.css';
import { resolveAssetUrl } from '../atoms/formatters.js';
import { renderHighlightedTextNodes } from '../discussions/AnnotatedTextRegion.js';
import { useHoveredThreadId } from '../discussions/DiscussionModeContext.js';
import discussionStyles from '../discussions/Discussions.module.css';
import { InlineEntityMention } from '../InlineEntityMention.js';
import {
  acquireInlineMarkdownTokenRegex,
  type InlineEntityRenderContext,
  isSafeLinkHref,
  nextInlineMarkdownToken,
  releaseInlineMarkdownTokenRegex,
} from './archivalMarkdownParser.js';
import type { CitationInteractionStore } from './citationInteractionStore.js';

export interface InlineCitationPayload {
  occurrenceKey: string;
  footnoteNumber: number;
  source: SourceRecord;
  media: MediaItem | null;
  mediaUrl: string | null;
}

export interface InlineCitationRenderContext {
  sourcesById?: ReadonlyMap<string, SourceRecord> | undefined;
  numberBySourceId: ReadonlyMap<string, number>;
  mediaItems?: readonly MediaItem[] | undefined;
  events?: readonly ArchiveEvent[] | undefined;
  subjectPersonId?: string | undefined;
  resolveMediaUrl: (media: MediaItem) => string | null;
  interactionStore: CitationInteractionStore;
  popoverId: string;
  onTriggerTouchInteraction: () => void;
  onTriggerPointerDown: (pointerType?: string) => void;
  onTriggerPointerCancel: () => void;
  onTriggerHover: (payload: InlineCitationPayload, anchorEl: HTMLButtonElement) => boolean;
  onTriggerLeave: (occurrenceKey: string) => boolean;
  onTriggerFocus: (payload: InlineCitationPayload, anchorEl: HTMLButtonElement) => boolean;
  onTriggerBlur: (event: React.FocusEvent<HTMLButtonElement>) => void;
  onTriggerClick: (
    payload: InlineCitationPayload,
    anchorEl: HTMLButtonElement,
    options?: { readonly focusPopover?: boolean }
  ) => void;
}

export interface InlineHighlightRenderContext {
  readonly spans: readonly HighlightSpanInput[];
  readonly cursor: { offset: number };
  readonly activeThreadId: string | null;
  readonly insideInteractive?: boolean | undefined;
  readonly onSelectThread: (threadId: string) => void;
  readonly onHoverThread: (threadId: string | null) => void;
}

function sliceSpansForChunk(
  spans: readonly HighlightSpanInput[],
  chunkStart: number,
  chunkLength: number
): HighlightSpanInput[] {
  const chunkEnd = chunkStart + chunkLength;
  const local: HighlightSpanInput[] = [];
  for (const span of spans) {
    if (span.end <= chunkStart || span.start >= chunkEnd) {
      continue;
    }
    local.push({
      threadId: span.threadId,
      start: Math.max(0, span.start - chunkStart),
      end: Math.min(chunkLength, span.end - chunkStart),
      threadKind: span.threadKind,
      status: span.status,
    });
  }
  return local;
}

function renderTextChunkWithHighlights(
  chunk: string,
  keyPrefix: string,
  highlightCtx: InlineHighlightRenderContext | undefined
): React.ReactNode[] {
  if (!chunk) {
    return [];
  }
  if (!highlightCtx) {
    return [chunk];
  }
  const start = highlightCtx.cursor.offset;
  highlightCtx.cursor.offset += chunk.length;
  const localSpans = sliceSpansForChunk(highlightCtx.spans, start, chunk.length);
  if (localSpans.length === 0) {
    return [chunk];
  }
  return renderHighlightedTextNodes({
    text: chunk,
    spans: localSpans,
    keyPrefix,
    activeThreadId: highlightCtx.activeThreadId,
    insideInteractive: highlightCtx.insideInteractive,
    onSelectThread: highlightCtx.onSelectThread,
    onHoverThread: highlightCtx.onHoverThread,
  });
}

interface HighlightedEntityMentionMarkProps {
  readonly primaryThreadId: string;
  readonly threadIds: readonly string[];
  readonly hasResearch: boolean;
  readonly activeThreadId: string | null;
  readonly children: React.ReactNode;
}

const HighlightedEntityMentionMark: React.FC<HighlightedEntityMentionMarkProps> = ({
  primaryThreadId,
  threadIds,
  hasResearch,
  activeThreadId,
  children,
}) => {
  const hoveredThreadId = useHoveredThreadId();
  const isActive =
    (activeThreadId !== null && threadIds.includes(activeThreadId)) ||
    (hoveredThreadId !== null && threadIds.includes(hoveredThreadId));
  return (
    <mark
      className={cx(
        discussionStyles,
        `discussion-mark${hasResearch ? ' discussion-mark-research' : ''}${isActive ? ' discussion-mark-active' : ''}`
      )}
      data-discussion-thread-id={primaryThreadId}
      data-discussion-active={isActive ? 'true' : 'false'}
    >
      {children}
    </mark>
  );
};

function wrapEntityMentionIfHighlighted(
  node: React.ReactNode,
  displayText: string,
  key: string,
  highlightCtx: InlineHighlightRenderContext | undefined
): React.ReactNode {
  if (!highlightCtx) {
    return node;
  }
  const start = highlightCtx.cursor.offset;
  highlightCtx.cursor.offset += displayText.length;
  const localSpans = sliceSpansForChunk(highlightCtx.spans, start, displayText.length);
  const primary = localSpans[0];
  if (!primary) {
    return node;
  }
  const hasResearch = localSpans.some((s) => s.threadKind === 'research_request');
  const threadIds = localSpans.map((s) => s.threadId);
  return (
    <HighlightedEntityMentionMark
      key={`${key}-hl`}
      primaryThreadId={primary.threadId}
      threadIds={threadIds}
      hasResearch={hasResearch}
      activeThreadId={highlightCtx.activeThreadId}
    >
      {node}
    </HighlightedEntityMentionMark>
  );
}

export function defaultResolveMediaUrl(media: MediaItem): string | null {
  const resolved = resolveAssetUrl(media.thumb_file || media.file);
  return resolved || null;
}

function renderPlainProseWithEntities(
  slice: string,
  keyPrefix: string,
  entityCtx?: InlineEntityRenderContext,
  seenAutoEntities?: Set<string>,
  highlightCtx?: InlineHighlightRenderContext
): React.ReactNode[] {
  if (!slice || !entityCtx?.autoRegex) {
    return renderTextChunkWithHighlights(slice, keyPrefix, highlightCtx);
  }

  const out: React.ReactNode[] = [];
  // Synchronous and non-reentrant: reuse the precompiled global regex rather than recompiling per slice.
  const regex = entityCtx.autoRegex.global
    ? entityCtx.autoRegex
    : new RegExp(entityCtx.autoRegex.source, 'gu');
  regex.lastIndex = 0;
  let lastIndex = 0;
  let matchIdx = 0;

  try {
    let match: RegExpExecArray | null = regex.exec(slice);

    while (match !== null) {
      const leadingPrefix = match[1] ?? '';
      const matchedText = match[2];
      const entityStart = match.index + leadingPrefix.length;
      if (entityStart > lastIndex) {
        out.push(
          ...renderTextChunkWithHighlights(
            slice.slice(lastIndex, entityStart),
            `${keyPrefix}-seg-${matchIdx}`,
            highlightCtx
          )
        );
      }
      if (!matchedText) {
        lastIndex = match.index + match[0].length;
        match = regex.exec(slice);
        continue;
      }
      const target = entityCtx.autoTargetsByText.get(matchedText);
      if (target && !seenAutoEntities?.has(target.key)) {
        seenAutoEntities?.add(target.key);
        const key = `${keyPrefix}-ae-${matchIdx}`;
        matchIdx += 1;
        if (target.kind === 'person') {
          out.push(
            wrapEntityMentionIfHighlighted(
              <InlineEntityMention
                key={key}
                kind="person"
                person={target.person}
                displayText={matchedText}
                baseUrl={entityCtx.baseUrl}
                pronunciations={entityCtx.pronunciations}
              />,
              matchedText,
              key,
              highlightCtx
            )
          );
        } else {
          out.push(
            wrapEntityMentionIfHighlighted(
              <InlineEntityMention
                key={key}
                kind="place"
                place={target.place}
                displayText={matchedText}
                baseUrl={entityCtx.baseUrl}
                pronunciations={entityCtx.pronunciations}
              />,
              matchedText,
              key,
              highlightCtx
            )
          );
        }
      } else {
        out.push(...renderTextChunkWithHighlights(matchedText, `${keyPrefix}-raw-${matchIdx}`, highlightCtx));
        matchIdx += 1;
      }

      lastIndex = match.index + match[0].length;
      match = regex.exec(slice);
    }
  } finally {
    regex.lastIndex = 0;
  }

  if (lastIndex < slice.length) {
    out.push(...renderTextChunkWithHighlights(slice.slice(lastIndex), `${keyPrefix}-tail`, highlightCtx));
  }

  return out;
}

interface InlineFootnoteTriggerProps {
  readonly occurrenceKey: string;
  readonly sourceId: string;
  readonly explicitMediaId: string | null;
  readonly footnoteNumber: number;
  readonly source: SourceRecord;
  readonly citationCtx: InlineCitationRenderContext;
}

const InlineFootnoteTrigger = memo<InlineFootnoteTriggerProps>(function InlineFootnoteTrigger({
  occurrenceKey,
  sourceId,
  explicitMediaId,
  footnoteNumber,
  source,
  citationCtx,
}) {
  const { interactionStore } = citationCtx;
  const subscribeActive = useCallback(
    (listener: () => void) => interactionStore.subscribeOccurrenceActive(occurrenceKey, listener),
    [interactionStore, occurrenceKey]
  );
  const getActiveSnapshot = useCallback(
    () => interactionStore.isOccurrenceActive(occurrenceKey),
    [interactionStore, occurrenceKey]
  );
  const subscribeHighlighted = useCallback(
    (listener: () => void) => interactionStore.subscribeSourceHighlight(sourceId, listener),
    [interactionStore, sourceId]
  );
  const getHighlightedSnapshot = useCallback(
    () => interactionStore.isSourceHighlighted(sourceId),
    [interactionStore, sourceId]
  );

  const isActive = useSyncExternalStore(subscribeActive, getActiveSnapshot, () => false);
  const isMarginaliaHighlighted = useSyncExternalStore(
    subscribeHighlighted,
    getHighlightedSnapshot,
    () => false
  );

  const buildPayload = (): InlineCitationPayload => {
    const media = resolveCitationMedia(
      sourceId,
      explicitMediaId,
      citationCtx.mediaItems,
      citationCtx.subjectPersonId,
      citationCtx.events
    );
    const mediaUrl = media ? citationCtx.resolveMediaUrl(media) : null;
    return {
      occurrenceKey,
      footnoteNumber,
      source,
      media,
      mediaUrl,
    };
  };

  return (
    <sup className={cx(markdownStyles, 'archival-footnote-sup')} data-discussion-ignore="true">
      <button
        type="button"
        data-citation-source-id={sourceId}
        className={cx(
          markdownStyles,
          `archival-footnote-ref${isActive ? ' is-active' : ''}${isMarginaliaHighlighted ? ' is-marginalia-highlighted' : ''}`
        )}
        aria-label={`Source citation ${footnoteNumber}: ${formatPublicCitation(source.citation)}`}
        aria-expanded={isActive}
        aria-controls={isActive ? citationCtx.popoverId : undefined}
        aria-haspopup="dialog"
        onPointerEnter={(e) => {
          if (isNonMousePointerType(e.pointerType)) {
            citationCtx.onTriggerTouchInteraction();
          }
        }}
        onPointerDown={(e) => {
          citationCtx.onTriggerPointerDown(e.pointerType);
        }}
        onPointerCancel={() => {
          citationCtx.onTriggerPointerCancel();
        }}
        onTouchStart={() => {
          citationCtx.onTriggerTouchInteraction();
        }}
        onMouseEnter={(e) => {
          if (citationCtx.onTriggerHover(buildPayload(), e.currentTarget)) {
            interactionStore.setHoveredSourceId(sourceId);
          }
        }}
        onMouseLeave={() => {
          if (citationCtx.onTriggerLeave(occurrenceKey)) {
            interactionStore.setHoveredSourceId(null);
          }
        }}
        onFocus={(e) => {
          if (citationCtx.onTriggerFocus(buildPayload(), e.currentTarget)) {
            interactionStore.setHoveredSourceId(sourceId);
          }
        }}
        onBlur={(e) => {
          interactionStore.setHoveredSourceId(null);
          citationCtx.onTriggerBlur(e);
        }}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !e.repeat && !e.altKey && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            e.stopPropagation();
            interactionStore.setHoveredSourceId(null);
            citationCtx.onTriggerClick(buildPayload(), e.currentTarget, { focusPopover: true });
          }
        }}
        onClick={(e) => {
          e.stopPropagation();
          interactionStore.setHoveredSourceId(null);
          citationCtx.onTriggerClick(buildPayload(), e.currentTarget);
        }}
      >
        [{footnoteNumber}]
      </button>
    </sup>
  );
});

export function renderInlineMarkdownNodes(
  text: string,
  keyPrefix: string,
  citationCtx?: InlineCitationRenderContext,
  entityCtx?: InlineEntityRenderContext,
  seenAutoEntities?: Set<string>,
  highlightCtx?: InlineHighlightRenderContext
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe = acquireInlineMarkdownTokenRegex();

  try {
    let lastIndex = 0;
    let match: RegExpExecArray | null = nextInlineMarkdownToken(tokenRe, text);
    let tokenIdx = 0;

    while (match !== null) {
      if (match.index > lastIndex) {
        nodes.push(
          ...renderPlainProseWithEntities(
            text.slice(lastIndex, match.index),
            `${keyPrefix}-p-${tokenIdx}`,
            entityCtx,
            seenAutoEntities,
            highlightCtx
          )
        );
      }

      const key = `${keyPrefix}-${tokenIdx}`;
      tokenIdx += 1;

      if (match[2] !== undefined || match[3] !== undefined) {
        const content = match[2] ?? match[3] ?? '';
        nodes.push(
          <strong key={key}>
            {renderInlineMarkdownNodes(content, key, citationCtx, entityCtx, seenAutoEntities, highlightCtx)}
          </strong>
        );
      } else if (match[4] !== undefined) {
        nodes.push(<code key={key}>{renderTextChunkWithHighlights(match[4], key, highlightCtx)}</code>);
      } else if (match[5] !== undefined) {
        const sourceId = match[5];
        const explicitMediaId = match[6] ?? null;
        const source = citationCtx?.sourcesById?.get(sourceId);
        const footnoteNumber = citationCtx?.numberBySourceId.get(sourceId);

        if (citationCtx && source && footnoteNumber !== undefined) {
          nodes.push(
            <InlineFootnoteTrigger
              key={key}
              occurrenceKey={key}
              sourceId={sourceId}
              explicitMediaId={explicitMediaId}
              footnoteNumber={footnoteNumber}
              source={source}
              citationCtx={citationCtx}
            />
          );
        }
        // Unresolved citation tokens are omitted so raw syntax never appears to readers.
      } else if (match[7] !== undefined && match[8] !== undefined) {
        const entityKind = match[7] as 'person' | 'place';
        const entityId = match[8];
        const explicitLabel = match[9]?.trim() || undefined;

        if (entityKind === 'person') {
          const person = entityCtx?.peopleById?.get(entityId);
          if (person) {
            if (person.is_living || person.full_name === 'Living') {
              nodes.push(...renderTextChunkWithHighlights('Living', key, highlightCtx));
            } else {
              seenAutoEntities?.add(`person:${person.id}`);
              const displayText = explicitLabel ?? person.full_name;
              nodes.push(
                wrapEntityMentionIfHighlighted(
                  <InlineEntityMention
                    key={key}
                    kind="person"
                    person={person}
                    displayText={displayText}
                    baseUrl={entityCtx?.baseUrl}
                    pronunciations={entityCtx?.pronunciations}
                  />,
                  displayText,
                  key,
                  highlightCtx
                )
              );
            }
          } else {
            nodes.push(...renderTextChunkWithHighlights(explicitLabel ?? entityId, key, highlightCtx));
          }
        } else {
          const place = entityCtx?.placesById?.get(entityId);
          if (place) {
            seenAutoEntities?.add(`place:${place.id}`);
            const displayText = explicitLabel ?? place.name;
            nodes.push(
              wrapEntityMentionIfHighlighted(
                <InlineEntityMention
                  key={key}
                  kind="place"
                  place={place}
                  displayText={displayText}
                  baseUrl={entityCtx?.baseUrl}
                  pronunciations={entityCtx?.pronunciations}
                />,
                displayText,
                key,
                highlightCtx
              )
            );
          } else {
            nodes.push(...renderTextChunkWithHighlights(explicitLabel ?? entityId, key, highlightCtx));
          }
        }
      } else if (match[10] !== undefined && match[11] !== undefined) {
        const label = match[10];
        const href = match[11].trim();
        if (isSafeLinkHref(href)) {
          const isExternal = /^https?:\/\//i.test(href);
          const linkHighlightCtx = highlightCtx ? { ...highlightCtx, insideInteractive: true } : undefined;
          nodes.push(
            <a
              key={key}
              href={href}
              className={cx(markdownStyles, 'archival-md-link')}
              target={isExternal ? '_blank' : undefined}
              rel={isExternal ? 'noopener noreferrer' : undefined}
            >
              {renderTextChunkWithHighlights(label, key, linkHighlightCtx)}
            </a>
          );
        } else {
          nodes.push(...renderTextChunkWithHighlights(label, key, highlightCtx));
        }
      } else if (match[12] !== undefined || match[13] !== undefined) {
        const content = match[12] ?? match[13] ?? '';
        nodes.push(
          <em key={key}>
            {renderInlineMarkdownNodes(content, key, citationCtx, entityCtx, seenAutoEntities, highlightCtx)}
          </em>
        );
      } else {
        nodes.push(...renderTextChunkWithHighlights(match[0], key, highlightCtx));
      }

      lastIndex = match.index + match[0].length;
      match = nextInlineMarkdownToken(tokenRe, text);
    }

    if (lastIndex < text.length) {
      nodes.push(
        ...renderPlainProseWithEntities(
          text.slice(lastIndex),
          `${keyPrefix}-tail`,
          entityCtx,
          seenAutoEntities,
          highlightCtx
        )
      );
    }
  } finally {
    releaseInlineMarkdownTokenRegex(tokenRe);
  }

  return nodes;
}
