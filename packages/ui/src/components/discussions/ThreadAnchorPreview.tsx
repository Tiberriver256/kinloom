import type { MediaItem } from '@kinloom/core';
import type React from 'react';
import { cx } from '../../lib/cx.js';
import { computeTextQuoteRevisionBadge, computeThreadRevisionBadge } from '../../lib/discussionModel.js';
import type { ResolvedDiscussionThread } from './DiscussionModeContext.js';
import styles from './Discussions.module.css';
import { MediaRegionAnchorCard } from './MediaRegionAnchorCard.js';
import type { RevisionSnapshotTarget } from './RevisionSnapshotDialog.js';

export function resolveThreadBadgePresentation(
  item: ResolvedDiscussionThread,
  fallbackCurrentRevisionId: number
): { readonly label: string; readonly className: string } {
  const { thread, textResolution, mediaResolution } = item;
  const effectiveCurrentRevisionId = item.targetRevisionId || fallbackCurrentRevisionId;
  const badge =
    textResolution !== null
      ? computeTextQuoteRevisionBadge(textResolution, effectiveCurrentRevisionId)
      : mediaResolution !== null
        ? computeThreadRevisionBadge(
            mediaResolution.status === 'anchored',
            mediaResolution.originRevisionId,
            effectiveCurrentRevisionId
          )
        : computeThreadRevisionBadge(true, thread.revision_id, effectiveCurrentRevisionId);

  const className =
    badge.kind === 'outdated'
      ? 'discussion-rev-badge discussion-rev-outdated'
      : badge.kind === 'reanchored'
        ? 'discussion-rev-badge discussion-rev-reanchored'
        : 'discussion-rev-badge discussion-rev-current';

  return { label: badge.label, className };
}

export interface ThreadAnchorPreviewProps {
  readonly item: ResolvedDiscussionThread;
  readonly mediaById: ReadonlyMap<string, MediaItem>;
  readonly baseUrl?: string | undefined;
  readonly canOpenMediaRegion: boolean;
  readonly onOpenMediaRegion: (mediaId: string, threadId: string) => void;
  readonly onViewRevision: (target: RevisionSnapshotTarget) => void;
}

export const ThreadAnchorPreview: React.FC<ThreadAnchorPreviewProps> = ({
  item,
  mediaById,
  baseUrl,
  canOpenMediaRegion,
  onOpenMediaRegion,
  onViewRevision,
}) => {
  const { thread, isOutdated } = item;

  if (thread.anchor.kind === 'text_quote' && !isOutdated) {
    return (
      <blockquote className={cx(styles, 'discussion-quote-preview')}>“{thread.anchor.exact}”</blockquote>
    );
  }

  if (thread.anchor.kind === 'text_quote' && isOutdated) {
    return (
      <details className={cx(styles, 'discussion-outdated-details')}>
        <summary className={cx(styles, 'discussion-outdated-summary')}>
          Show original quoted passage (Rev #{thread.anchor.revision_id})
        </summary>
        <p className={cx(styles, 'discussion-quote-preview')}>
          {thread.anchor.prefix && (
            <span className={cx(styles, 'discussion-quote-context')}>…{thread.anchor.prefix}</span>
          )}
          <mark className={cx(styles, 'discussion-quote-exact')}>{thread.anchor.exact}</mark>
          {thread.anchor.suffix && (
            <span className={cx(styles, 'discussion-quote-context')}>{thread.anchor.suffix}…</span>
          )}
        </p>
        <div className={cx(styles, 'discussion-outdated-actions')}>
          <button
            type="button"
            className={cx(styles, 'discussion-secondary-btn')}
            onClick={(event) => {
              onViewRevision({
                revisionId: thread.anchor.revision_id,
                anchor: thread.anchor.kind === 'text_quote' ? thread.anchor : null,
                triggerEl: event.currentTarget,
              });
            }}
          >
            View Rev #{thread.anchor.revision_id}
          </button>
        </div>
      </details>
    );
  }

  const mediaAnchor = thread.anchor.kind === 'media_region' ? thread.anchor : null;

  return (
    <>
      {mediaAnchor && (
        <MediaRegionAnchorCard
          anchor={mediaAnchor}
          media={mediaById.get(mediaAnchor.media_id)}
          baseUrl={baseUrl}
          isResearch={thread.thread_kind === 'research_request'}
          onOpen={
            canOpenMediaRegion
              ? () => {
                  onOpenMediaRegion(mediaAnchor.media_id, thread.thread_id);
                }
              : undefined
          }
        />
      )}
      {isOutdated && (
        <div className={cx(styles, 'discussion-outdated-actions')}>
          <button
            type="button"
            className={cx(styles, 'discussion-secondary-btn')}
            onClick={(event) => {
              onViewRevision({
                revisionId: thread.anchor.revision_id,
                anchor: null,
                triggerEl: event.currentTarget,
              });
            }}
          >
            View Rev #{thread.anchor.revision_id}
          </button>
        </div>
      )}
    </>
  );
};
