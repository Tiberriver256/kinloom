import type React from 'react';
import { useId } from 'react';
import { ArchivalToast } from '../../components/ArchivalPrimitives.js';
import { cx } from '../../lib/cx.js';
import type { UiRecipeComment } from '../../lib/recipes/comments.js';
import { useKinloomPluginContext } from '../PluginContext.js';
import {
  RecipeCommentCard,
  RecipeCommentComposer,
  RecipeCommentReplyForm,
  RecipeDeleteCommentModal,
} from './RecipeCommentParts.js';
import recipeStyles from './Recipes.module.css';
import { useRecipeComments } from './useRecipeComments.js';

export interface RecipeCommentsSectionProps {
  readonly recipeSlug: string;
  readonly initialCommentCount: number;
  readonly canComment: boolean;
  readonly onCommentCountChange?: (nextCount: number) => void;
}

function resolveReadonlyCommentsNotice(hasCreateComment: boolean, isAuthenticated: boolean): string {
  if (!hasCreateComment) {
    return 'Comments are read-only in this archive.';
  }
  return isAuthenticated
    ? 'Comments are currently restricted on this archive.'
    : 'Sign in as a family archive member to join the discussion.';
}

interface RecipeCommentThreadItemProps {
  readonly thread: ReturnType<typeof useRecipeComments>['threads'][number];
  readonly state: ReturnType<typeof useRecipeComments>;
  readonly canUpdate: boolean;
  readonly canDelete: boolean;
  readonly editInputId: string;
  readonly editErrorId: string;
  readonly replyInputId: string;
  readonly replyErrorId: string;
  readonly onStartReply: (parentId: string, parentAuthorName: string) => void;
  readonly onStartEdit: (commentId: string, body: string) => void;
  readonly onRequestDelete: (comment: UiRecipeComment, hasActiveReplies: boolean) => void;
  readonly onCancelInteraction: () => void;
}

const RecipeCommentThreadItem: React.FC<RecipeCommentThreadItemProps> = ({
  thread,
  state,
  canUpdate,
  canDelete,
  editInputId,
  editErrorId,
  replyInputId,
  replyErrorId,
  onStartReply,
  onStartEdit,
  onRequestDelete,
  onCancelInteraction,
}) => {
  const hasActiveReplies = thread.replies.some((r) => !r.deleted);
  const isReplyingHere =
    state.interaction.kind === 'replying' && state.interaction.parentId === thread.root.id;

  return (
    <li className={cx(recipeStyles, 'recipe-comment-thread')}>
      <RecipeCommentCard
        comment={thread.root}
        isReply={false}
        hasActiveReplies={hasActiveReplies}
        canPostComment={state.canPostComment}
        canUpdate={canUpdate}
        canDelete={canDelete}
        busyAction={state.busyAction}
        interaction={state.interaction}
        editInputId={editInputId}
        editErrorId={editErrorId}
        editInputRef={state.editInputRef}
        onStartReply={onStartReply}
        onStartEdit={onStartEdit}
        onRequestDelete={onRequestDelete}
        onChangeEditBody={(commentId, body) =>
          state.setInteraction({ kind: 'editing', commentId, body, error: null })
        }
        onSubmitEdit={(e) => {
          void state.handleSubmitEdit(e);
        }}
        onShortcutSubmitEdit={() => {
          void state.submitEditBody();
        }}
        onCancelInteraction={onCancelInteraction}
      />

      {isReplyingHere && state.interaction.kind === 'replying' && (
        <RecipeCommentReplyForm
          parentAuthorName={state.interaction.parentAuthorName}
          body={state.interaction.body}
          error={state.interaction.error}
          busyAction={state.busyAction}
          replyInputId={replyInputId}
          replyErrorId={replyErrorId}
          replyInputRef={state.replyInputRef}
          onChangeBody={(body) => {
            if (state.interaction.kind === 'replying') {
              state.setInteraction({ ...state.interaction, body, error: null });
            }
          }}
          onSubmit={(e) => {
            void state.handleSubmitReply(e);
          }}
          onShortcutSubmit={() => {
            void state.submitReplyBody();
          }}
          onCancel={onCancelInteraction}
        />
      )}

      {thread.replies.length > 0 && (
        <ol
          aria-label={`Replies to ${thread.root.author_name ?? 'removed comment'}`}
          className={cx(recipeStyles, 'recipe-comment-replies')}
        >
          {thread.replies.map((reply) => (
            <li key={reply.id}>
              <RecipeCommentCard
                comment={reply}
                isReply
                hasActiveReplies={false}
                canPostComment={state.canPostComment}
                canUpdate={canUpdate}
                canDelete={canDelete}
                busyAction={state.busyAction}
                interaction={state.interaction}
                editInputId={editInputId}
                editErrorId={editErrorId}
                editInputRef={state.editInputRef}
                onStartReply={onStartReply}
                onStartEdit={onStartEdit}
                onRequestDelete={onRequestDelete}
                onChangeEditBody={(commentId, body) =>
                  state.setInteraction({ kind: 'editing', commentId, body, error: null })
                }
                onSubmitEdit={(e) => {
                  void state.handleSubmitEdit(e);
                }}
                onShortcutSubmitEdit={() => {
                  void state.submitEditBody();
                }}
                onCancelInteraction={onCancelInteraction}
              />
            </li>
          ))}
        </ol>
      )}
    </li>
  );
};

export const RecipeCommentsSection: React.FC<RecipeCommentsSectionProps> = ({
  recipeSlug,
  initialCommentCount,
  canComment: canCommentProp,
  onCommentCountChange,
}) => {
  const { session } = useKinloomPluginContext();
  const headingId = useId();
  const composerId = useId();
  const composerHintId = useId();
  const composerErrorId = useId();
  const replyInputId = useId();
  const replyErrorId = useId();
  const editInputId = useId();
  const editErrorId = useId();

  const state = useRecipeComments(recipeSlug, initialCommentCount, canCommentProp, onCommentCountChange);
  const canUpdate = Boolean(state.client.updateRecipeComment);
  const canDelete = Boolean(state.client.deleteRecipeComment);

  const handleStartReply = (parentId: string, parentAuthorName: string): void => {
    state.setFeedback(null);
    state.setInteraction({ kind: 'replying', parentId, parentAuthorName, body: '', error: null });
  };

  const handleStartEdit = (commentId: string, body: string): void => {
    state.setFeedback(null);
    state.setInteraction({ kind: 'editing', commentId, body, error: null });
  };

  const handleRequestDelete = (comment: UiRecipeComment, hasActiveReplies: boolean): void => {
    state.setFeedback(null);
    state.setInteraction({ kind: 'confirm_delete', comment, hasActiveReplies });
  };

  const handleCancelInteraction = (): void => {
    state.setInteraction({ kind: 'idle' });
  };

  return (
    <section
      aria-labelledby={headingId}
      className={cx(recipeStyles, 'recipe-comments-section recipe-print-hide')}
    >
      <div className={cx(recipeStyles, 'recipe-comments-header')}>
        <h2 id={headingId} className={cx(recipeStyles, 'recipe-section-heading')}>
          Family Discussion
        </h2>
        <span className={cx(recipeStyles, 'recipe-comments-count')}>
          {`${state.commentCount}\u00A0${state.commentCount === 1 ? 'comment' : 'comments'}`}
        </span>
      </div>

      {state.feedback && (
        <ArchivalToast
          tone={state.feedback.tone}
          message={state.feedback.message}
          onDismiss={() => state.setFeedback(null)}
        />
      )}

      {state.loadError && (
        <ArchivalToast tone="error" message={state.loadError} onDismiss={() => state.setLoadError(null)} />
      )}

      {state.loading && (
        <output aria-live="polite" className={cx(recipeStyles, 'recipe-banner-meta')}>
          Loading family discussion…
        </output>
      )}

      {!state.loading && state.threads.length === 0 && (
        <p className={cx(recipeStyles, 'recipe-comments-empty')}>
          {state.canPostComment
            ? 'Share a memory or cooking note about this recipe.'
            : 'No comments on this recipe yet.'}
        </p>
      )}

      {!state.loading && state.threads.length > 0 && (
        <ol className={cx(recipeStyles, 'recipe-comment-list')}>
          {state.threads.map((thread) => (
            <RecipeCommentThreadItem
              key={thread.root.id}
              thread={thread}
              state={state}
              canUpdate={canUpdate}
              canDelete={canDelete}
              editInputId={editInputId}
              editErrorId={editErrorId}
              replyInputId={replyInputId}
              replyErrorId={replyErrorId}
              onStartReply={handleStartReply}
              onStartEdit={handleStartEdit}
              onRequestDelete={handleRequestDelete}
              onCancelInteraction={handleCancelInteraction}
            />
          ))}
        </ol>
      )}

      {state.canPostComment ? (
        <RecipeCommentComposer
          composerId={composerId}
          composerHintId={composerHintId}
          composerErrorId={composerErrorId}
          composerRef={state.composerRef}
          body={state.composerBody}
          error={state.composerError}
          busyAction={state.busyAction}
          onChangeBody={(val) => {
            state.setComposerBody(val);
            if (state.composerError) {
              state.setComposerError(null);
            }
          }}
          onWhitespaceBlur={() => state.setComposerError('Enter a comment before posting.')}
          onSubmit={(e) => {
            void state.handleSubmitTopLevel(e);
          }}
          onShortcutSubmit={() => {
            void state.submitTopLevelBody();
          }}
        />
      ) : (
        <p className={cx(recipeStyles, 'recipe-comments-readonly-note')}>
          {resolveReadonlyCommentsNotice(
            Boolean(state.client.createRecipeComment),
            Boolean(session?.authenticated)
          )}
        </p>
      )}

      <RecipeDeleteCommentModal
        open={state.interaction.kind === 'confirm_delete'}
        hasActiveReplies={state.interaction.kind === 'confirm_delete' && state.interaction.hasActiveReplies}
        isAdminDeletingOther={
          state.interaction.kind === 'confirm_delete' &&
          session?.role === 'admin' &&
          !state.interaction.comment.can_edit
        }
        busyAction={state.busyAction}
        onConfirm={() => {
          void state.handleConfirmDelete();
        }}
        onClose={() => {
          if (!state.busyAction) {
            handleCancelInteraction();
          }
        }}
      />
    </section>
  );
};
