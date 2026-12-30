import type React from 'react';
import { ArchivalMarkdown } from '../../components/ArchivalMarkdown.js';
import { ArchivalModal } from '../../components/ArchivalPrimitives.js';
import { cx } from '../../lib/cx.js';
import { formatArchivalTimestamp } from '../../lib/formatTimestamp.js';
import {
  formatDeletedCommentTombstone,
  RECIPE_COMMENT_MAX_LENGTH,
  type UiRecipeComment,
} from '../../lib/recipes/comments.js';
import recipeStyles from './Recipes.module.css';
import { type CommentInteractionState, isCommentSubmitShortcut } from './recipeCommentsHelpers.js';

const RecipeCommentTombstone: React.FC<{
  readonly comment: UiRecipeComment;
  readonly isReply: boolean;
}> = ({ comment, isReply }) => (
  <article
    className={cx(
      recipeStyles,
      isReply
        ? 'recipe-comment-card recipe-comment-card-reply recipe-comment-tombstone'
        : 'recipe-comment-card recipe-comment-tombstone'
    )}
  >
    <header className={cx(recipeStyles, 'recipe-comment-meta')}>
      <span className={cx(recipeStyles, 'recipe-comment-tombstone-label')}>
        {formatDeletedCommentTombstone(comment.deleted_by_role)}
      </span>
      <time
        dateTime={comment.created_at}
        title={comment.created_at}
        className={cx(recipeStyles, 'recipe-comment-time')}
      >
        {formatArchivalTimestamp(comment.created_at)}
      </time>
    </header>
  </article>
);

const RecipeCommentEditForm: React.FC<{
  readonly commentId: string;
  readonly body: string;
  readonly error: string | null;
  readonly busyAction: boolean;
  readonly editInputId: string;
  readonly editErrorId: string;
  readonly editInputRef: React.RefObject<HTMLTextAreaElement | null>;
  readonly onChangeBody: (commentId: string, body: string) => void;
  readonly onSubmit: (event: React.FormEvent) => void;
  readonly onShortcutSubmit: () => void;
  readonly onCancel: () => void;
}> = ({
  commentId,
  body,
  error,
  busyAction,
  editInputId,
  editErrorId,
  editInputRef,
  onChangeBody,
  onSubmit,
  onShortcutSubmit,
  onCancel,
}) => (
  <form noValidate className={cx(recipeStyles, 'recipe-comment-inline-form')} onSubmit={onSubmit}>
    <label htmlFor={editInputId} className={cx(recipeStyles, 'recipe-filter-label')}>
      Edit comment
    </label>
    <textarea
      ref={editInputRef}
      id={editInputId}
      rows={3}
      maxLength={RECIPE_COMMENT_MAX_LENGTH}
      value={body}
      disabled={busyAction}
      aria-invalid={error ? 'true' : 'false'}
      aria-describedby={error ? editErrorId : undefined}
      className={cx(recipeStyles, 'recipe-editor-textarea')}
      onChange={(e) => onChangeBody(commentId, e.target.value)}
      onKeyDown={(e) => {
        if (isCommentSubmitShortcut(e)) {
          e.preventDefault();
          onShortcutSubmit();
        }
      }}
    />
    {error && (
      <p id={editErrorId} role="alert" className={cx(recipeStyles, 'recipe-field-error')}>
        {error}
      </p>
    )}
    <div className={cx(recipeStyles, 'recipe-comment-form-actions')}>
      <button type="submit" disabled={busyAction} className={cx(recipeStyles, 'recipe-primary-btn')}>
        {busyAction ? 'Saving…' : 'Save Changes'}
      </button>
      <button
        type="button"
        disabled={busyAction}
        className={cx(recipeStyles, 'recipe-clear-btn')}
        onClick={onCancel}
      >
        Cancel
      </button>
    </div>
  </form>
);

const RecipeCommentActionButtons: React.FC<{
  readonly comment: UiRecipeComment;
  readonly authorLabel: string;
  readonly isReply: boolean;
  readonly hasActiveReplies: boolean;
  readonly canPostComment: boolean;
  readonly canUpdate: boolean;
  readonly canDelete: boolean;
  readonly busyAction: boolean;
  readonly onStartReply: (parentId: string, parentAuthorName: string) => void;
  readonly onStartEdit: (commentId: string, body: string) => void;
  readonly onRequestDelete: (comment: UiRecipeComment, hasActiveReplies: boolean) => void;
}> = ({
  comment,
  authorLabel,
  isReply,
  hasActiveReplies,
  canPostComment,
  canUpdate,
  canDelete,
  busyAction,
  onStartReply,
  onStartEdit,
  onRequestDelete,
}) => (
  <div className={cx(recipeStyles, 'recipe-comment-actions')}>
    {!isReply && canPostComment && (
      <button
        type="button"
        disabled={busyAction}
        aria-label={`Reply to ${authorLabel}`}
        className={cx(recipeStyles, 'recipe-photo-mini-btn')}
        onClick={() => onStartReply(comment.id, authorLabel)}
      >
        Reply
      </button>
    )}
    {comment.can_edit && canUpdate && (
      <button
        type="button"
        disabled={busyAction}
        aria-label={`Edit comment by ${authorLabel}`}
        className={cx(recipeStyles, 'recipe-photo-mini-btn')}
        onClick={() => onStartEdit(comment.id, comment.body_md)}
      >
        Edit
      </button>
    )}
    {comment.can_delete && canDelete && (
      <button
        type="button"
        disabled={busyAction}
        aria-label={`Delete comment by ${authorLabel}`}
        className={cx(recipeStyles, 'recipe-photo-mini-btn recipe-photo-mini-btn-danger')}
        onClick={() => onRequestDelete(comment, hasActiveReplies)}
      >
        Delete
      </button>
    )}
  </div>
);

interface RecipeCommentCardProps {
  readonly comment: UiRecipeComment;
  readonly isReply: boolean;
  readonly hasActiveReplies: boolean;
  readonly canPostComment: boolean;
  readonly canUpdate: boolean;
  readonly canDelete: boolean;
  readonly busyAction: boolean;
  readonly interaction: CommentInteractionState;
  readonly editInputId: string;
  readonly editErrorId: string;
  readonly editInputRef: React.RefObject<HTMLTextAreaElement | null>;
  readonly onStartReply: (parentId: string, parentAuthorName: string) => void;
  readonly onStartEdit: (commentId: string, body: string) => void;
  readonly onRequestDelete: (comment: UiRecipeComment, hasActiveReplies: boolean) => void;
  readonly onChangeEditBody: (commentId: string, body: string) => void;
  readonly onSubmitEdit: (event: React.FormEvent) => void;
  readonly onShortcutSubmitEdit: () => void;
  readonly onCancelInteraction: () => void;
}

export const RecipeCommentCard: React.FC<RecipeCommentCardProps> = ({
  comment,
  isReply,
  hasActiveReplies,
  canPostComment,
  canUpdate,
  canDelete,
  busyAction,
  interaction,
  editInputId,
  editErrorId,
  editInputRef,
  onStartReply,
  onStartEdit,
  onRequestDelete,
  onChangeEditBody,
  onSubmitEdit,
  onShortcutSubmitEdit,
  onCancelInteraction,
}) => {
  if (comment.deleted) {
    return <RecipeCommentTombstone comment={comment} isReply={isReply} />;
  }

  const authorLabel = comment.author_name?.trim() || 'Archive member';
  const isEditing = interaction.kind === 'editing' && interaction.commentId === comment.id;

  return (
    <article
      className={cx(
        recipeStyles,
        isReply ? 'recipe-comment-card recipe-comment-card-reply' : 'recipe-comment-card'
      )}
    >
      <header className={cx(recipeStyles, 'recipe-comment-meta')}>
        <div className={cx(recipeStyles, 'recipe-comment-byline')}>
          <strong className={cx(recipeStyles, 'recipe-comment-author')}>{authorLabel}</strong>
          <time
            dateTime={comment.created_at}
            title={comment.created_at}
            className={cx(recipeStyles, 'recipe-comment-time')}
          >
            {formatArchivalTimestamp(comment.created_at)}
          </time>
          {comment.edited_at !== null && (
            <span className={cx(recipeStyles, 'recipe-comment-edited')} title={`Edited ${comment.edited_at}`}>
              (edited)
            </span>
          )}
        </div>

        <RecipeCommentActionButtons
          comment={comment}
          authorLabel={authorLabel}
          isReply={isReply}
          hasActiveReplies={hasActiveReplies}
          canPostComment={canPostComment}
          canUpdate={canUpdate}
          canDelete={canDelete}
          busyAction={busyAction}
          onStartReply={onStartReply}
          onStartEdit={onStartEdit}
          onRequestDelete={onRequestDelete}
        />
      </header>

      {isEditing ? (
        <RecipeCommentEditForm
          commentId={comment.id}
          body={interaction.body}
          error={interaction.error}
          busyAction={busyAction}
          editInputId={editInputId}
          editErrorId={editErrorId}
          editInputRef={editInputRef}
          onChangeBody={onChangeEditBody}
          onSubmit={onSubmitEdit}
          onShortcutSubmit={onShortcutSubmitEdit}
          onCancel={onCancelInteraction}
        />
      ) : (
        <div className={cx(recipeStyles, 'recipe-comment-body')}>
          <ArchivalMarkdown markdown={comment.body_md} />
        </div>
      )}
    </article>
  );
};

interface RecipeCommentReplyFormProps {
  readonly parentAuthorName: string;
  readonly body: string;
  readonly error: string | null;
  readonly busyAction: boolean;
  readonly replyInputId: string;
  readonly replyErrorId: string;
  readonly replyInputRef: React.RefObject<HTMLTextAreaElement | null>;
  readonly onChangeBody: (body: string) => void;
  readonly onSubmit: (event: React.FormEvent) => void;
  readonly onShortcutSubmit: () => void;
  readonly onCancel: () => void;
}

export const RecipeCommentReplyForm: React.FC<RecipeCommentReplyFormProps> = ({
  parentAuthorName,
  body,
  error,
  busyAction,
  replyInputId,
  replyErrorId,
  replyInputRef,
  onChangeBody,
  onSubmit,
  onShortcutSubmit,
  onCancel,
}) => (
  <form
    noValidate
    className={cx(recipeStyles, 'recipe-comment-inline-form recipe-comment-reply-form')}
    onSubmit={onSubmit}
  >
    <label htmlFor={replyInputId} className={cx(recipeStyles, 'recipe-filter-label')}>
      Reply to {parentAuthorName}
    </label>
    <textarea
      ref={replyInputRef}
      id={replyInputId}
      rows={3}
      maxLength={RECIPE_COMMENT_MAX_LENGTH}
      value={body}
      disabled={busyAction}
      placeholder="Write a reply…"
      aria-invalid={error ? 'true' : 'false'}
      aria-describedby={error ? replyErrorId : undefined}
      className={cx(recipeStyles, 'recipe-editor-textarea')}
      onChange={(e) => onChangeBody(e.target.value)}
      onKeyDown={(e) => {
        if (isCommentSubmitShortcut(e)) {
          e.preventDefault();
          onShortcutSubmit();
        }
      }}
    />
    {error && (
      <p id={replyErrorId} role="alert" className={cx(recipeStyles, 'recipe-field-error')}>
        {error}
      </p>
    )}
    <div className={cx(recipeStyles, 'recipe-comment-form-actions')}>
      <button type="submit" disabled={busyAction} className={cx(recipeStyles, 'recipe-primary-btn')}>
        {busyAction ? 'Posting…' : 'Post Reply'}
      </button>
      <button
        type="button"
        disabled={busyAction}
        className={cx(recipeStyles, 'recipe-clear-btn')}
        onClick={onCancel}
      >
        Cancel
      </button>
    </div>
  </form>
);

interface RecipeCommentComposerProps {
  readonly composerId: string;
  readonly composerHintId: string;
  readonly composerErrorId: string;
  readonly composerRef: React.RefObject<HTMLTextAreaElement | null>;
  readonly body: string;
  readonly error: string | null;
  readonly busyAction: boolean;
  readonly onChangeBody: (value: string) => void;
  readonly onWhitespaceBlur: () => void;
  readonly onSubmit: (event: React.FormEvent) => void;
  readonly onShortcutSubmit: () => void;
}

export const RecipeCommentComposer: React.FC<RecipeCommentComposerProps> = ({
  composerId,
  composerHintId,
  composerErrorId,
  composerRef,
  body,
  error,
  busyAction,
  onChangeBody,
  onWhitespaceBlur,
  onSubmit,
  onShortcutSubmit,
}) => (
  <form noValidate className={cx(recipeStyles, 'recipe-comment-composer')} onSubmit={onSubmit}>
    <label htmlFor={composerId} className={cx(recipeStyles, 'recipe-filter-label')}>
      Add a cooking note or family memory
    </label>
    <textarea
      ref={composerRef}
      id={composerId}
      rows={4}
      maxLength={RECIPE_COMMENT_MAX_LENGTH}
      value={body}
      disabled={busyAction}
      placeholder="Share a memory, variation, or kitchen tip…"
      aria-invalid={error ? 'true' : 'false'}
      aria-describedby={error ? `${composerErrorId} ${composerHintId}` : composerHintId}
      className={cx(recipeStyles, 'recipe-editor-textarea')}
      onChange={(e) => onChangeBody(e.target.value)}
      onBlur={(e) => {
        const currentValue = e.currentTarget.value;
        if (currentValue.length > 0 && currentValue.trim().length === 0) {
          onWhitespaceBlur();
        }
      }}
      onKeyDown={(e) => {
        if (isCommentSubmitShortcut(e)) {
          e.preventDefault();
          onShortcutSubmit();
        }
      }}
    />
    {error && (
      <p id={composerErrorId} role="alert" className={cx(recipeStyles, 'recipe-field-error')}>
        {error}
      </p>
    )}
    <div className={cx(recipeStyles, 'recipe-comment-composer-footer')}>
      <p id={composerHintId} className={cx(recipeStyles, 'recipe-editor-hint')}>
        {body.trim().length}/{RECIPE_COMMENT_MAX_LENGTH} characters · Supports **bold**, *italic*, and lists ·{' '}
        <span className={cx(recipeStyles, 'recipe-shortcut-nowrap')}>⌘/⌃+Enter</span> to post
      </p>
      <button type="submit" disabled={busyAction} className={cx(recipeStyles, 'recipe-primary-btn')}>
        {busyAction ? 'Posting…' : 'Post Comment'}
      </button>
    </div>
  </form>
);

export const RecipeDeleteCommentModal: React.FC<{
  readonly open: boolean;
  readonly hasActiveReplies: boolean;
  readonly isAdminDeletingOther?: boolean;
  readonly busyAction: boolean;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}> = ({ open, hasActiveReplies, isAdminDeletingOther = false, busyAction, onConfirm, onClose }) => (
  <ArchivalModal open={open} title="Delete this comment?" onClose={onClose}>
    <p className={cx(recipeStyles, 'recipe-detail-summary')}>
      {hasActiveReplies
        ? `This comment has active replies, so removing it will leave a ${formatDeletedCommentTombstone(isAdminDeletingOther ? 'admin' : 'author')} placeholder to keep the thread intact.`
        : 'Remove this comment from the recipe discussion?'}
    </p>
    <div className={cx(recipeStyles, 'recipe-conflict-actions')}>
      <button
        type="button"
        disabled={busyAction}
        className={cx(recipeStyles, 'recipe-photo-mini-btn recipe-photo-mini-btn-danger')}
        onClick={onConfirm}
      >
        {busyAction ? 'Deleting…' : 'Confirm Delete'}
      </button>
      <button
        type="button"
        disabled={busyAction}
        className={cx(recipeStyles, 'recipe-clear-btn')}
        onClick={onClose}
      >
        Cancel
      </button>
    </div>
  </ArchivalModal>
);
