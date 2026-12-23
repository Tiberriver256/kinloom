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
          Share a memory or cooking note about this recipe.
        </p>
      )}

      {!state.loading && state.threads.length > 0 && (
        <ol className={cx(recipeStyles, 'recipe-comment-list')}>
          {state.threads.map((thread) => {
            const hasActiveReplies = thread.replies.some((r) => !r.deleted);
            const isReplyingHere =
              state.interaction.kind === 'replying' && state.interaction.parentId === thread.root.id;

            return (
              <li key={thread.root.id} className={cx(recipeStyles, 'recipe-comment-thread')}>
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
                  onStartReply={handleStartReply}
                  onStartEdit={handleStartEdit}
                  onRequestDelete={handleRequestDelete}
                  onChangeEditBody={(commentId, body) =>
                    state.setInteraction({ kind: 'editing', commentId, body, error: null })
                  }
                  onSubmitEdit={(e) => {
                    void state.handleSubmitEdit(e);
                  }}
                  onShortcutSubmitEdit={() => {
                    void state.submitEditBody();
                  }}
                  onCancelInteraction={handleCancelInteraction}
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
                    onCancel={handleCancelInteraction}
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
                          onStartReply={handleStartReply}
                          onStartEdit={handleStartEdit}
                          onRequestDelete={handleRequestDelete}
                          onChangeEditBody={(commentId, body) =>
                            state.setInteraction({ kind: 'editing', commentId, body, error: null })
                          }
                          onSubmitEdit={(e) => {
                            void state.handleSubmitEdit(e);
                          }}
                          onShortcutSubmitEdit={() => {
                            void state.submitEditBody();
                          }}
                          onCancelInteraction={handleCancelInteraction}
                        />
                      </li>
                    ))}
                  </ol>
                )}
              </li>
            );
          })}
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
          {session?.authenticated
            ? 'Comments are currently restricted on this archive.'
            : 'Sign in as a family archive member to join the discussion.'}
        </p>
      )}

      <RecipeDeleteCommentModal
        open={state.interaction.kind === 'confirm_delete'}
        hasActiveReplies={state.interaction.kind === 'confirm_delete' && state.interaction.hasActiveReplies}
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
