import type { ArchiveEvent, MediaItem, Person, Place, Pronunciation, SourceRecord } from '@kinloom/core';
import { extractNarrativeCitations, resolveCitationMedia } from '@kinloom/core';
import type React from 'react';
import { useMemo, useState } from 'react';
import { useOptionalArchiveData } from '../context/ArchiveDataContext.js';
import { cx } from '../lib/cx.js';
import { type FolioMarginaliaCitation, partitionMarkdownBlockMarginalia } from '../lib/marginaliaModel.js';
import marginaliaStyles from '../styles/FolioMarginalia.module.css';
import markdownStyles from './ArchivalMarkdown.module.css';
import { CitationPopover } from './CitationPopover.js';
import { useOptionalAnnotatedField } from './discussions/DiscussionModeContext.js';
import { FolioMarginaliaRail } from './FolioMarginalia.js';
import {
  defaultResolveMediaUrl,
  type InlineCitationRenderContext,
  type InlineHighlightRenderContext,
  renderInlineMarkdownNodes,
} from './markdown/archivalInlineRenderer.js';
import {
  buildEntityRenderContext,
  type InlineEntityRenderContext,
  type MarkdownBlock,
  parseMarkdownBlocks,
} from './markdown/archivalMarkdownParser.js';
import { InlineMediaStripFigure, type OpenMediaOptions } from './markdown/InlineMediaStripFigure.js';
import { useCitationPopover } from './markdown/useCitationPopover.js';
import { hasPronunciationContent } from './PronunciationBadge.js';

export {
  extractArchivalMarkdownPlainText,
  formatNarrativeDateSpan,
  parseMarkdownBlocks,
} from './markdown/archivalMarkdownParser.js';
export type { OpenMediaOptions };

export interface ArchivalMarkdownProps {
  markdown: string;
  className?: string | undefined;
  sourcesById?: ReadonlyMap<string, SourceRecord> | undefined;
  mediaItems?: readonly MediaItem[] | undefined;
  events?: readonly ArchiveEvent[] | undefined;
  subjectPersonId?: string | undefined;
  peopleById?: ReadonlyMap<string, Person> | undefined;
  placesById?: ReadonlyMap<string, Place> | undefined;
  pronunciations?: Readonly<Record<string, Pronunciation>> | undefined;
  linkedPersonIds?: readonly string[] | undefined;
  linkedPlaceIds?: readonly string[] | undefined;
  narrativeSourceIds?: readonly string[] | undefined;
  readableSourceIds?: ReadonlySet<string> | undefined;
  marginaliaMode?: 'off' | 'folio' | undefined;
  baseUrl?: string | undefined;
  onInspectSource?: ((sourceId: string) => void) | undefined;
  onReadSource?: ((sourceId: string) => void) | undefined;
  onOpenMedia?: ((media: MediaItem, options?: OpenMediaOptions) => void) | undefined;
  resolveMediaUrl?: ((media: MediaItem) => string | null) | undefined;
}

interface MediaStripRenderContext {
  readonly mediaById?: ReadonlyMap<string, MediaItem> | undefined;
  readonly mediaItems?: readonly MediaItem[] | undefined;
  readonly peopleById?: ReadonlyMap<string, Person> | undefined;
  readonly baseUrl?: string | undefined;
  readonly resolveMediaUrl?: ((media: MediaItem) => string | null) | undefined;
  readonly onOpenMedia?: ((media: MediaItem, options?: OpenMediaOptions) => void) | undefined;
}

const EMPTY_READABLE_IDS: ReadonlySet<string> = new Set();
const EMPTY_SOURCE_IDS: readonly string[] = [];

function buildMediaByIdMap(
  mediaItems: readonly MediaItem[] | undefined
): ReadonlyMap<string, MediaItem> | undefined {
  if (!mediaItems || mediaItems.length === 0) {
    return undefined;
  }
  const map = new Map<string, MediaItem>();
  for (const item of mediaItems) {
    if (!map.has(item.id)) {
      map.set(item.id, item);
    }
  }
  return map;
}

function renderMarkdownBlock(
  block: MarkdownBlock,
  blockKey: string,
  citationCtx: InlineCitationRenderContext | undefined,
  entityCtx: InlineEntityRenderContext | undefined,
  highlightCtx: InlineHighlightRenderContext | undefined,
  mediaStripCtx: MediaStripRenderContext
): React.ReactNode {
  switch (block.kind) {
    case 'media_strip':
      return (
        <InlineMediaStripFigure
          strip={block.strip}
          mediaById={mediaStripCtx.mediaById}
          mediaItems={mediaStripCtx.mediaItems}
          peopleById={mediaStripCtx.peopleById}
          baseUrl={mediaStripCtx.baseUrl}
          resolveMediaUrl={mediaStripCtx.resolveMediaUrl}
          onOpenMedia={mediaStripCtx.onOpenMedia}
        />
      );
    case 'heading':
      return block.level === 3 ? (
        <h4 className={cx(markdownStyles, 'archival-md-heading')} data-discussion-block="true">
          {renderInlineMarkdownNodes(block.text, blockKey, citationCtx, undefined, undefined, highlightCtx)}
        </h4>
      ) : (
        <h5 className={cx(markdownStyles, 'archival-md-subheading')} data-discussion-block="true">
          {renderInlineMarkdownNodes(block.text, blockKey, citationCtx, undefined, undefined, highlightCtx)}
        </h5>
      );
    case 'blockquote':
      return (
        <blockquote className={cx(markdownStyles, 'archival-md-quote')} data-discussion-block="true">
          {renderInlineMarkdownNodes(block.text, blockKey, citationCtx, entityCtx, new Set(), highlightCtx)}
        </blockquote>
      );
    case 'list':
      return block.ordered ? (
        <ol className={cx(markdownStyles, 'archival-md-list')}>
          {block.items.map((item, itemIdx) => {
            if (highlightCtx && itemIdx > 0) {
              highlightCtx.cursor.offset += 1;
            }
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: markdown list items have no stable ID beyond block+index
              <li key={`${blockKey}-li-${itemIdx}`} data-discussion-block="true">
                {renderInlineMarkdownNodes(
                  item,
                  `${blockKey}-li-${itemIdx}`,
                  citationCtx,
                  entityCtx,
                  new Set(),
                  highlightCtx
                )}
              </li>
            );
          })}
        </ol>
      ) : (
        <ul className={cx(markdownStyles, 'archival-md-list')}>
          {block.items.map((item, itemIdx) => {
            if (highlightCtx && itemIdx > 0) {
              highlightCtx.cursor.offset += 1;
            }
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: markdown list items have no stable ID beyond block+index
              <li key={`${blockKey}-li-${itemIdx}`} data-discussion-block="true">
                {renderInlineMarkdownNodes(
                  item,
                  `${blockKey}-li-${itemIdx}`,
                  citationCtx,
                  entityCtx,
                  new Set(),
                  highlightCtx
                )}
              </li>
            );
          })}
        </ul>
      );
    case 'paragraph':
      return (
        <p className={cx(markdownStyles, 'archival-md-p')} data-discussion-block="true">
          {renderInlineMarkdownNodes(block.text, blockKey, citationCtx, entityCtx, new Set(), highlightCtx)}
        </p>
      );
    default: {
      const _exhaustive: never = block;
      return _exhaustive;
    }
  }
}

export const ArchivalMarkdown: React.FC<ArchivalMarkdownProps> = ({
  markdown,
  className,
  sourcesById,
  mediaItems,
  events,
  subjectPersonId,
  peopleById,
  placesById,
  pronunciations: pronunciationsProp,
  linkedPersonIds,
  linkedPlaceIds,
  narrativeSourceIds = EMPTY_SOURCE_IDS,
  readableSourceIds: readableSourceIdsProp,
  marginaliaMode = 'off',
  baseUrl,
  onInspectSource,
  onReadSource,
  onOpenMedia,
  resolveMediaUrl,
}) => {
  const archiveData = useOptionalArchiveData();
  const annotatedField = useOptionalAnnotatedField();
  const effectivePronunciations = pronunciationsProp ?? archiveData?.pronunciations;
  const effectiveReadableSourceIds =
    readableSourceIdsProp ?? archiveData?.readableSourceIds ?? EMPTY_READABLE_IDS;
  const effectiveMediaItems = mediaItems ?? archiveData?.bundle?.media;
  const [hoveredSourceId, setHoveredSourceId] = useState<string | null>(null);
  const blocks = useMemo(() => parseMarkdownBlocks(markdown), [markdown]);
  const hasMediaStrips = useMemo(() => blocks.some((block) => block.kind === 'media_strip'), [blocks]);
  const mediaById = useMemo(
    () => (hasMediaStrips ? buildMediaByIdMap(effectiveMediaItems) : undefined),
    [hasMediaStrips, effectiveMediaItems]
  );
  const keyedBlocks = useMemo(() => {
    const seen = new Map<string, number>();
    return blocks.map((block) => {
      const raw =
        block.kind === 'list'
          ? `${block.ordered ? 'ol' : 'ul'}:${block.items.join('\n')}`
          : block.kind === 'media_strip'
            ? block.strip.raw
            : block.text;
      const base = `${block.kind}:${raw.slice(0, 64)}:${raw.length}`;
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      return {
        block,
        key: count === 0 ? base : `${base}#${count}`,
      };
    });
  }, [blocks]);
  const extractedCitations = useMemo(
    () => (sourcesById ? extractNarrativeCitations(markdown, { knownSourceIds: sourcesById }) : null),
    [markdown, sourcesById]
  );

  const {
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
  } = useCitationPopover();

  const highlightedSourceId = hoveredSourceId ?? activePopover?.source.id ?? null;

  const citationCtx: InlineCitationRenderContext | undefined = useMemo(() => {
    if (!sourcesById || !extractedCitations) {
      return undefined;
    }
    return {
      sourcesById,
      numberBySourceId: extractedCitations.numberBySourceId,
      mediaItems,
      events,
      subjectPersonId,
      resolveMediaUrl: resolveMediaUrl ?? defaultResolveMediaUrl,
      activeKey: activePopover?.occurrenceKey ?? null,
      highlightedSourceId,
      popoverId,
      onHoverSourceId: setHoveredSourceId,
      onTriggerTouchInteraction: handleTriggerTouchInteraction,
      onTriggerPointerDown: handleTriggerPointerDown,
      onTriggerPointerCancel: handleTriggerPointerCancel,
      onTriggerHover: handleTriggerHover,
      onTriggerLeave: handleTriggerLeave,
      onTriggerFocus: handleTriggerFocus,
      onTriggerBlur: handleTriggerBlur,
      onTriggerClick: handleTriggerClick,
    };
  }, [
    sourcesById,
    extractedCitations,
    mediaItems,
    events,
    subjectPersonId,
    resolveMediaUrl,
    activePopover?.occurrenceKey,
    highlightedSourceId,
    popoverId,
    handleTriggerTouchInteraction,
    handleTriggerPointerDown,
    handleTriggerPointerCancel,
    handleTriggerHover,
    handleTriggerLeave,
    handleTriggerFocus,
    handleTriggerBlur,
    handleTriggerClick,
  ]);

  const entityCtx: InlineEntityRenderContext | undefined = useMemo(
    () =>
      buildEntityRenderContext({
        peopleById,
        placesById,
        pronunciations: effectivePronunciations,
        linkedPersonIds,
        linkedPlaceIds,
        subjectPersonId,
        baseUrl,
        hasPronunciation: hasPronunciationContent,
      }),
    [
      peopleById,
      placesById,
      effectivePronunciations,
      linkedPersonIds,
      linkedPlaceIds,
      subjectPersonId,
      baseUrl,
    ]
  );

  const partitionedMarginalia = useMemo(() => {
    if (marginaliaMode !== 'folio' || !sourcesById || !extractedCitations) {
      return null;
    }
    const partitioned = partitionMarkdownBlockMarginalia({
      blocks,
      extractedCitations,
      narrativeSourceIds,
      sourcesById,
      readableSourceIds: effectiveReadableSourceIds,
      mediaItems,
      events,
      subjectPersonId,
      resolveScanUrl: resolveMediaUrl ?? defaultResolveMediaUrl,
    });
    const hasAnyCitations =
      partitioned.byBlockIndex.some((list) => list.length > 0) || partitioned.trailingCitations.length > 0;
    return hasAnyCitations ? partitioned : null;
  }, [
    marginaliaMode,
    sourcesById,
    extractedCitations,
    blocks,
    narrativeSourceIds,
    effectiveReadableSourceIds,
    mediaItems,
    events,
    subjectPersonId,
    resolveMediaUrl,
  ]);

  if (blocks.length === 0) {
    return null;
  }

  const handleOpenMarginaliaScan = onOpenMedia
    ? (item: FolioMarginaliaCitation): void => {
        const media = resolveCitationMedia(item.sourceId, null, mediaItems, subjectPersonId, events);
        if (media) {
          onOpenMedia(media);
        } else if (onInspectSource) {
          onInspectSource(item.sourceId);
        }
      }
    : undefined;

  const highlightCtx: InlineHighlightRenderContext | undefined =
    annotatedField && annotatedField.spans.length > 0
      ? {
          spans: annotatedField.spans,
          cursor: { offset: 0 },
          activeThreadId: annotatedField.activeThreadId,
          onSelectThread: annotatedField.onSelectThread,
          onHoverThread: annotatedField.onHoverThread,
        }
      : undefined;

  const mediaStripCtx: MediaStripRenderContext = {
    mediaById,
    mediaItems,
    peopleById,
    baseUrl,
    resolveMediaUrl,
    onOpenMedia,
  };

  let seenProseBlocks = 0;

  return (
    <div className={cx(markdownStyles, className ? `archival-markdown ${className}` : 'archival-markdown')}>
      {keyedBlocks.map(({ block, key: blockKey }, idx) => {
        if (block.kind !== 'media_strip') {
          if (highlightCtx && seenProseBlocks > 0) {
            highlightCtx.cursor.offset += 1;
          }
          seenProseBlocks += 1;
        }
        const content = renderMarkdownBlock(
          block,
          blockKey,
          citationCtx,
          entityCtx,
          highlightCtx,
          mediaStripCtx
        );
        if (!partitionedMarginalia) {
          return <div key={blockKey}>{content}</div>;
        }
        const isLastBlock = idx === keyedBlocks.length - 1;
        const rowCitations: readonly FolioMarginaliaCitation[] = isLastBlock
          ? [...(partitionedMarginalia.byBlockIndex[idx] ?? []), ...partitionedMarginalia.trailingCitations]
          : (partitionedMarginalia.byBlockIndex[idx] ?? []);

        return (
          <div key={blockKey} className={cx(marginaliaStyles, 'folio-marginalia-row')}>
            <div className={cx(marginaliaStyles, 'folio-marginalia-main')}>{content}</div>
            {rowCitations.length > 0 ? (
              <FolioMarginaliaRail
                items={rowCitations}
                ariaLabel={`Citations for paragraph ${idx + 1}`}
                highlightedSourceId={highlightedSourceId}
                onHoverSourceId={setHoveredSourceId}
                onInspectCitation={
                  onInspectSource
                    ? (item) => {
                        onInspectSource(item.sourceId);
                      }
                    : undefined
                }
                onReadSource={onReadSource}
                onOpenScan={handleOpenMarginaliaScan}
              />
            ) : (
              <div className={cx(marginaliaStyles, 'folio-marginalia-rail-empty')} aria-hidden="true" />
            )}
          </div>
        );
      })}

      {activePopover && (
        <CitationPopover
          id={popoverId}
          footnoteNumber={activePopover.footnoteNumber}
          source={activePopover.source}
          media={activePopover.media}
          mediaUrl={activePopover.mediaUrl}
          anchorEl={activePopover.anchorEl}
          popoverRef={popoverRef}
          onMouseEnter={clearCloseTimer}
          onMouseLeave={() => {
            scheduleClose(activePopover.occurrenceKey);
          }}
          onBlur={handlePopoverBlur}
          onClose={closePopover}
          onInspectSource={onInspectSource}
          onOpenMedia={onOpenMedia}
        />
      )}
    </div>
  );
};
