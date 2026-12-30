import type { MediaItem } from '@kinloom/core';
import type React from 'react';
import { useState } from 'react';
import { cx } from '../../lib/cx.js';
import {
  computeTextQuoteRevisionBadge,
  computeThreadRevisionBadge,
  formatDiscussionStatusLabel,
} from '../../lib/discussionModel.js';
import { CopyThreadLinkButton } from './CopyThreadLinkButton.js';
import type { ResolvedDiscussionThread } from './DiscussionModeContext.js';
import styles from './Discussions.module.css';
import type { RevisionSnapshotTarget } from './RevisionSnapshotDialog.js';
import { ThreadAnchorPreview } from './ThreadAnchorPreview.js';
import { ThreadCommentRow } from './ThreadCommentRow.js';
import { ThreadReplySection } from './ThreadReplySection.js';

function resolveThreadBadgePresentation(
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

export interface DiscussionThreadCardProps {
  readonly item: ResolvedDiscussionThread;
  readonly currentRevisionId: number;
  readonly isActive: boolean;
  readonly canContribute: boolean;
  readonly isAdmin: boolean;
  readonly currentUserName: string | null;
  readonly mediaById: ReadonlyMap<string, MediaItem>;
  readonly baseUrl?: string | undefined;
  readonly canOpenMediaRegion: boolean;
  readonly onSelect: (threadId: string) => void;
  readonly onHover: (threadId: string | null) => void;
  readonly onOpenMediaRegion: (mediaId: string, threadId: string) => void;
  readonly onReply: (threadId: string, bodyMd: string) => Promise<void>;
  readonly onDeleteComment: (commentId: string) => Promise<void>;
  readonly onViewRevision: (target: RevisionSnapshotTarget) => void;
}

export const DiscussionThreadCard: React.FC<DiscussionThreadCardProps> = ({
  item,
  currentRevisionId,
  isActive,
  canContribute,
  isAdmin,
  currentUserName,
  mediaById,
  baseUrl,
  canOpenMediaRegion,
  onSelect,
  onHover,
  onOpenMediaRegion,
  onReply,
  onDeleteComment,
  onViewRevision,
}) => {
  const { thread, isOutdated } = item;
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const badge = resolveThreadBadgePresentation(item, currentRevisionId);
  const cardClasses = [
    'discussion-card',
    isActive ? 'discussion-card-active' : '',
    thread.thread_kind === 'research_request' ? 'discussion-card-research' : '',
    isOutdated ? 'discussion-card-outdated' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const handleConfirmDelete = async (commentId: string): Promise<void> => {
    setDeleteBusy(true);
    try {
      await onDeleteComment(commentId);
      setConfirmDeleteId(null);
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <article
      id={`discussion-thread-${thread.thread_id}`}
      data-thread-id={thread.thread_id}
      className={cx(styles, cardClasses)}
    >
      <div className={cx(styles, 'discussion-card-top')}>
        <div className={cx(styles, 'discussion-chip-row')}>
          <button
            type="button"
            aria-pressed={isActive}
            className={cx(
              styles,
              thread.thread_kind === 'research_request'
                ? 'discussion-kind-chip discussion-kind-research'
                : 'discussion-kind-chip discussion-kind-comment'
            )}
            onMouseEnter={() => {
              onHover(thread.thread_id);
            }}
            onMouseLeave={() => {
              onHover(null);
            }}
            onFocus={() => {
              onHover(thread.thread_id);
            }}
            onBlur={() => {
              onHover(null);
            }}
            onClick={() => {
              onSelect(thread.thread_id);
            }}
          >
            {thread.thread_kind === 'research_request' ? 'Research Request' : 'Comment'}
          </button>
          {thread.thread_kind === 'research_request' && (
            <span
              className={cx(
                styles,
                thread.status === 'answered'
                  ? 'discussion-status-chip discussion-status-answered'
                  : 'discussion-status-chip'
              )}
            >
              {formatDiscussionStatusLabel(thread.status)}
            </span>
          )}
        </div>
        <div className={cx(styles, 'discussion-card-top-right')}>
          <span className={cx(styles, badge.className)}>{badge.label}</span>
          <CopyThreadLinkButton threadId={thread.thread_id} />
        </div>
      </div>

      <ThreadAnchorPreview
        item={item}
        mediaById={mediaById}
        baseUrl={baseUrl}
        canOpenMediaRegion={canOpenMediaRegion}
        onOpenMediaRegion={onOpenMediaRegion}
        onViewRevision={onViewRevision}
      />

      <ul className={cx(styles, 'discussion-comments-list')}>
        {(() => {
          const activeCommentCount = thread.comments.filter((c) => c.deleted_at === null).length;
          const isResearchRequest = thread.thread_kind === 'research_request';
          return thread.comments.map((comment) => {
            const canDelete =
              isAdmin ||
              (canContribute && currentUserName !== null && comment.author_name === currentUserName);
            return (
              <ThreadCommentRow
                key={comment.comment_id}
                comment={comment}
                linkedSources={thread.linked_sources}
                isSoleActiveComment={activeCommentCount === 1}
                isResearchRequest={isResearchRequest}
                canDelete={canDelete}
                confirmingDelete={confirmDeleteId === comment.comment_id}
                deleting={deleteBusy}
                onRequestDelete={setConfirmDeleteId}
                onCancelDelete={() => {
                  setConfirmDeleteId(null);
                }}
                onConfirmDelete={handleConfirmDelete}
              />
            );
          });
        })()}
      </ul>

      {canContribute && (
        <ThreadReplySection
          threadId={thread.thread_id}
          isAnsweredResearch={thread.thread_kind === 'research_request' && thread.status === 'answered'}
          onReply={onReply}
        />
      )}
    </article>
  );
};
