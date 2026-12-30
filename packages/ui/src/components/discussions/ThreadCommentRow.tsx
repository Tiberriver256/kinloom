import type { DiscussionComment } from '@kinloom/core';
import type React from 'react';
import { cx } from '../../lib/cx.js';
import { formatDiscussionAuthorRoleLabel, formatDiscussionTimestamp } from '../../lib/discussionModel.js';
import type { ResolvedDiscussionThread } from './DiscussionModeContext.js';
import styles from './Discussions.module.css';

export interface ThreadCommentRowProps {
  readonly comment: DiscussionComment;
  readonly linkedSources: ResolvedDiscussionThread['thread']['linked_sources'];
  readonly isSoleActiveComment?: boolean | undefined;
  readonly isResearchRequest?: boolean | undefined;
  readonly canDelete: boolean;
  readonly confirmingDelete: boolean;
  readonly deleting: boolean;
  readonly onRequestDelete: (commentId: string) => void;
  readonly onCancelDelete: () => void;
  readonly onConfirmDelete: (commentId: string) => Promise<void>;
}

export const ThreadCommentRow: React.FC<ThreadCommentRowProps> = ({
  comment,
  linkedSources,
  isSoleActiveComment = false,
  isResearchRequest = false,
  canDelete,
  confirmingDelete,
  deleting,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}) => {
  if (comment.deleted_at !== null) {
    return null;
  }

  const deletePrompt = isSoleActiveComment
    ? `Delete this ${isResearchRequest ? 'research request' : 'discussion thread'} permanently? This cannot be undone.`
    : comment.is_resolution
      ? 'Delete this resolution comment permanently? The request will stay marked Answered.'
      : 'Delete this comment permanently? This cannot be undone.';
  const deleteActionLabel = isSoleActiveComment
    ? isResearchRequest
      ? 'Delete Request'
      : 'Delete Thread'
    : 'Delete Comment';

  return (
    <li className={cx(styles, 'discussion-comment-item')}>
      <div className={cx(styles, 'discussion-comment-meta')}>
        <span className={cx(styles, 'discussion-comment-author')}>
          <span>{comment.author_name}</span>
          <span className={cx(styles, 'discussion-role-chip')}>
            {formatDiscussionAuthorRoleLabel(comment.author_role)}
          </span>
        </span>
        <time dateTime={comment.created_at}>{formatDiscussionTimestamp(comment.created_at)}</time>
      </div>

      {comment.is_resolution ? (
        <div className={cx(styles, 'discussion-resolution-box')}>
          <span className={cx(styles, 'discussion-resolution-heading')}>Resolution</span>
          <p className={cx(styles, 'discussion-comment-body')}>{comment.body_md}</p>
          {linkedSources.length > 0 && (
            <div role="group" className={cx(styles, 'discussion-source-chips')} aria-label="Linked sources">
              {linkedSources.map((src) => (
                <span key={src.id} className={cx(styles, 'discussion-source-chip')}>
                  {src.title}
                </span>
              ))}
            </div>
          )}
        </div>
      ) : (
        <p className={cx(styles, 'discussion-comment-body')}>{comment.body_md}</p>
      )}

      {canDelete && (
        <div className={cx(styles, 'discussion-confirm-row')}>
          {confirmingDelete ? (
            <>
              <span>{deletePrompt}</span>
              <button
                type="button"
                className={cx(styles, 'discussion-danger-btn')}
                disabled={deleting}
                onClick={(event) => {
                  event.stopPropagation();
                  void onConfirmDelete(comment.comment_id);
                }}
              >
                {deleting ? 'Deleting…' : deleteActionLabel}
              </button>
              <button
                type="button"
                className={cx(styles, 'discussion-secondary-btn')}
                disabled={deleting}
                onClick={(event) => {
                  event.stopPropagation();
                  onCancelDelete();
                }}
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              className={cx(styles, 'discussion-subtle-delete-btn')}
              onClick={(event) => {
                event.stopPropagation();
                onRequestDelete(comment.comment_id);
              }}
            >
              Delete
            </button>
          )}
        </div>
      )}
    </li>
  );
};
