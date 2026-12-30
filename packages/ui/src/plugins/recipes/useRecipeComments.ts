import type React from 'react';
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import type { RecipesClient } from '../../adapters/recipesClient.js';
import {
  countActiveRecipeComments,
  groupRecipeCommentThreads,
  type UiRecipeComment,
  validateRecipeCommentBody,
} from '../../lib/recipes/comments.js';
import { useRecipesPlugin } from './RecipesContext.js';
import {
  type CommentFeedbackBanner,
  type CommentInteractionState,
  pruneDeletedCommentLocally,
} from './recipeCommentsHelpers.js';

function formatCommentError(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

interface RecipeCommentsScope {
  readonly client: RecipesClient;
  readonly recipeSlug: string;
}

interface RecipeCommentsState {
  readonly scope: RecipeCommentsScope;
  readonly comments: readonly UiRecipeComment[];
  readonly loadedCommentCount: number | null;
  readonly serverCanCommentOverride: { readonly forProp: boolean; readonly value: boolean } | null;
  readonly loading: boolean;
  readonly loadError: string | null;
  readonly composerBody: string;
  readonly composerError: string | null;
  readonly busyAction: boolean;
  readonly interaction: CommentInteractionState;
  readonly feedback: CommentFeedbackBanner | null;
}

type RecipeCommentsAction =
  | {
      readonly type: 'load_success';
      readonly scope: RecipeCommentsScope;
      readonly comments: readonly UiRecipeComment[];
      readonly count: number;
      readonly canCommentOverride: { readonly forProp: boolean; readonly value: boolean } | null;
    }
  | { readonly type: 'load_error'; readonly scope: RecipeCommentsScope; readonly error: string }
  | { readonly type: 'set_load_error'; readonly scope: RecipeCommentsScope; readonly error: string | null }
  | { readonly type: 'set_composer_body'; readonly body: string }
  | {
      readonly type: 'set_composer_error';
      readonly scope: RecipeCommentsScope;
      readonly error: string | null;
    }
  | { readonly type: 'set_busy'; readonly busy: boolean }
  | {
      readonly type: 'set_interaction';
      readonly scope: RecipeCommentsScope;
      readonly interaction: CommentInteractionState;
    }
  | {
      readonly type: 'set_feedback';
      readonly scope: RecipeCommentsScope;
      readonly feedback: CommentFeedbackBanner | null;
    }
  | {
      readonly type: 'comment_created';
      readonly scope: RecipeCommentsScope;
      readonly comment: UiRecipeComment;
      readonly count: number;
      readonly clearComposer: boolean;
      readonly feedback: CommentFeedbackBanner;
    }
  | {
      readonly type: 'comment_updated';
      readonly scope: RecipeCommentsScope;
      readonly comment: UiRecipeComment;
      readonly feedback: CommentFeedbackBanner;
    }
  | {
      readonly type: 'comments_replaced';
      readonly scope: RecipeCommentsScope;
      readonly comments: readonly UiRecipeComment[];
      readonly count: number;
      readonly feedback: CommentFeedbackBanner;
    };

function createScopeBaseState(scope: RecipeCommentsScope, composerBody: string): RecipeCommentsState {
  return {
    scope,
    comments: [],
    loadedCommentCount: null,
    serverCanCommentOverride: null,
    loading: Boolean(scope.client.listRecipeComments),
    loadError: null,
    composerBody,
    composerError: null,
    busyAction: false,
    interaction: { kind: 'idle' },
    feedback: null,
  };
}

function alignStateToScope(state: RecipeCommentsState, scope: RecipeCommentsScope): RecipeCommentsState {
  if (state.scope.client === scope.client && state.scope.recipeSlug === scope.recipeSlug) {
    return state;
  }
  return createScopeBaseState(scope, state.composerBody);
}

function recipeCommentsReducer(
  state: RecipeCommentsState,
  action: RecipeCommentsAction
): RecipeCommentsState {
  switch (action.type) {
    case 'load_success':
      return {
        ...alignStateToScope(state, action.scope),
        comments: action.comments,
        loadedCommentCount: action.count,
        serverCanCommentOverride: action.canCommentOverride,
        loading: false,
        loadError: null,
      };
    case 'load_error':
      return {
        ...alignStateToScope(state, action.scope),
        loading: false,
        loadError: action.error,
      };
    case 'set_load_error':
      return { ...alignStateToScope(state, action.scope), loadError: action.error };
    case 'set_composer_body':
      return { ...state, composerBody: action.body };
    case 'set_composer_error':
      return { ...alignStateToScope(state, action.scope), composerError: action.error };
    case 'set_busy':
      return { ...state, busyAction: action.busy };
    case 'set_interaction':
      return { ...alignStateToScope(state, action.scope), interaction: action.interaction };
    case 'set_feedback':
      return { ...alignStateToScope(state, action.scope), feedback: action.feedback };
    case 'comment_created': {
      const aligned = alignStateToScope(state, action.scope);
      return {
        ...aligned,
        comments: [...aligned.comments, action.comment],
        loadedCommentCount: action.count,
        composerBody: action.clearComposer ? '' : aligned.composerBody,
        interaction: action.clearComposer ? aligned.interaction : { kind: 'idle' },
        feedback: action.feedback,
      };
    }
    case 'comment_updated': {
      const aligned = alignStateToScope(state, action.scope);
      return {
        ...aligned,
        comments: aligned.comments.map((c) => (c.id === action.comment.id ? action.comment : c)),
        interaction: { kind: 'idle' },
        feedback: action.feedback,
      };
    }
    case 'comments_replaced':
      return {
        ...alignStateToScope(state, action.scope),
        comments: action.comments,
        loadedCommentCount: action.count,
        interaction: { kind: 'idle' },
        feedback: action.feedback,
      };
  }
}

export function useRecipeComments(
  recipeSlug: string,
  initialCommentCount: number,
  canCommentProp: boolean,
  onCommentCountChange?: (nextCount: number) => void
) {
  const { client } = useRecipesPlugin();
  const currentScope = useMemo<RecipeCommentsScope>(() => ({ client, recipeSlug }), [client, recipeSlug]);

  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const replyInputRef = useRef<HTMLTextAreaElement | null>(null);
  const editInputRef = useRef<HTMLTextAreaElement | null>(null);
  const onCommentCountChangeRef = useRef(onCommentCountChange);
  const canCommentPropRef = useRef(canCommentProp);
  useEffect(() => {
    onCommentCountChangeRef.current = onCommentCountChange;
    canCommentPropRef.current = canCommentProp;
  }, [onCommentCountChange, canCommentProp]);

  const [rawState, dispatch] = useReducer(recipeCommentsReducer, currentScope, (scope) =>
    createScopeBaseState(scope, '')
  );

  const state = alignStateToScope(rawState, currentScope);
  const commentCount = state.loadedCommentCount ?? initialCommentCount;
  const serverCanComment =
    state.serverCanCommentOverride && state.serverCanCommentOverride.forProp === canCommentProp
      ? state.serverCanCommentOverride.value
      : canCommentProp;

  const setLoadError = useCallback(
    (error: string | null) => {
      dispatch({ type: 'set_load_error', scope: currentScope, error });
    },
    [currentScope]
  );

  const setComposerBody = useCallback((body: string) => {
    dispatch({ type: 'set_composer_body', body });
  }, []);

  const setComposerError = useCallback(
    (error: string | null) => {
      dispatch({ type: 'set_composer_error', scope: currentScope, error });
    },
    [currentScope]
  );

  const setInteraction = useCallback(
    (interaction: CommentInteractionState) => {
      dispatch({ type: 'set_interaction', scope: currentScope, interaction });
    },
    [currentScope]
  );

  const setFeedback = useCallback(
    (feedback: CommentFeedbackBanner | null) => {
      dispatch({ type: 'set_feedback', scope: currentScope, feedback });
    },
    [currentScope]
  );

  useEffect(() => {
    if (!client.listRecipeComments) {
      return undefined;
    }

    const controller = new AbortController();
    let cancelled = false;

    void client
      .listRecipeComments(recipeSlug, { signal: controller.signal })
      .then((res) => {
        if (cancelled) {
          return;
        }
        const nextComments = res === null ? [] : res.comments;
        const nextCount = res === null ? 0 : (res.comment_count ?? countActiveRecipeComments(res.comments));
        const canCommentOverride =
          res?.permissions !== undefined
            ? { forProp: canCommentPropRef.current, value: res.permissions.can_comment }
            : null;
        onCommentCountChangeRef.current?.(nextCount);
        dispatch({
          type: 'load_success',
          scope: currentScope,
          comments: nextComments,
          count: nextCount,
          canCommentOverride,
        });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          dispatch({
            type: 'load_error',
            scope: currentScope,
            error: formatCommentError(err, 'Unable to load recipe discussion right now.'),
          });
        }
      });

    return (): void => {
      cancelled = true;
      controller.abort();
    };
  }, [client, currentScope, recipeSlug]);

  const threads = useMemo(() => groupRecipeCommentThreads(state.comments), [state.comments]);
  const canPostComment = Boolean(serverCanComment && client.createRecipeComment);

  const submitTopLevelBody = async (): Promise<void> => {
    if (!canPostComment || !client.createRecipeComment || state.busyAction) {
      return;
    }
    const validated = validateRecipeCommentBody(state.composerBody);
    if (!validated.ok) {
      setComposerError(validated.error);
      composerRef.current?.focus();
      return;
    }
    dispatch({ type: 'set_busy', busy: true });
    setComposerError(null);
    setFeedback(null);
    try {
      const created = await client.createRecipeComment(recipeSlug, {
        body_md: validated.body_md,
        parent_comment_id: null,
      });
      onCommentCountChangeRef.current?.(created.comment_count);
      dispatch({
        type: 'comment_created',
        scope: currentScope,
        comment: created.comment,
        count: created.comment_count,
        clearComposer: true,
        feedback: { tone: 'success', message: 'Comment posted.' },
      });
    } catch (err: unknown) {
      setFeedback({ tone: 'error', message: formatCommentError(err, 'Unable to post comment.') });
    } finally {
      dispatch({ type: 'set_busy', busy: false });
    }
  };

  const submitReplyBody = async (): Promise<void> => {
    if (
      !canPostComment ||
      !client.createRecipeComment ||
      state.busyAction ||
      state.interaction.kind !== 'replying'
    ) {
      return;
    }
    const validated = validateRecipeCommentBody(state.interaction.body);
    if (!validated.ok) {
      setInteraction({ ...state.interaction, error: validated.error });
      replyInputRef.current?.focus();
      return;
    }
    dispatch({ type: 'set_busy', busy: true });
    setFeedback(null);
    try {
      const created = await client.createRecipeComment(recipeSlug, {
        body_md: validated.body_md,
        parent_comment_id: state.interaction.parentId,
      });
      onCommentCountChangeRef.current?.(created.comment_count);
      dispatch({
        type: 'comment_created',
        scope: currentScope,
        comment: created.comment,
        count: created.comment_count,
        clearComposer: false,
        feedback: { tone: 'success', message: 'Reply posted.' },
      });
    } catch (err: unknown) {
      setFeedback({ tone: 'error', message: formatCommentError(err, 'Unable to post reply.') });
    } finally {
      dispatch({ type: 'set_busy', busy: false });
    }
  };

  const submitEditBody = async (): Promise<void> => {
    if (!client.updateRecipeComment || state.busyAction || state.interaction.kind !== 'editing') {
      return;
    }
    const validated = validateRecipeCommentBody(state.interaction.body);
    if (!validated.ok) {
      setInteraction({ ...state.interaction, error: validated.error });
      editInputRef.current?.focus();
      return;
    }
    dispatch({ type: 'set_busy', busy: true });
    setFeedback(null);
    try {
      const updated = await client.updateRecipeComment(recipeSlug, state.interaction.commentId, {
        body_md: validated.body_md,
      });
      dispatch({
        type: 'comment_updated',
        scope: currentScope,
        comment: updated.comment,
        feedback: { tone: 'success', message: 'Comment updated.' },
      });
    } catch (err: unknown) {
      setFeedback({ tone: 'error', message: formatCommentError(err, 'Unable to update comment.') });
    } finally {
      dispatch({ type: 'set_busy', busy: false });
    }
  };

  const handleConfirmDelete = async (): Promise<void> => {
    if (!client.deleteRecipeComment || state.busyAction || state.interaction.kind !== 'confirm_delete') {
      return;
    }
    const target = state.interaction.comment;
    dispatch({ type: 'set_busy', busy: true });
    setFeedback(null);
    try {
      await client.deleteRecipeComment(recipeSlug, target.id);
      const refreshed = client.listRecipeComments ? await client.listRecipeComments(recipeSlug) : null;
      const nextComments = refreshed
        ? refreshed.comments
        : pruneDeletedCommentLocally(state.comments, target);
      const nextCount = refreshed?.comment_count ?? countActiveRecipeComments(nextComments);
      onCommentCountChangeRef.current?.(nextCount);
      dispatch({
        type: 'comments_replaced',
        scope: currentScope,
        comments: nextComments,
        count: nextCount,
        feedback: { tone: 'success', message: 'Comment removed.' },
      });
    } catch (err: unknown) {
      setInteraction({ kind: 'idle' });
      setFeedback({ tone: 'error', message: formatCommentError(err, 'Unable to delete comment.') });
    } finally {
      dispatch({ type: 'set_busy', busy: false });
    }
  };

  const handleSubmitTopLevel = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    await submitTopLevelBody();
  };

  const handleSubmitReply = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    await submitReplyBody();
  };

  const handleSubmitEdit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    await submitEditBody();
  };

  return {
    client,
    composerRef,
    replyInputRef,
    editInputRef,
    threads,
    commentCount,
    canPostComment,
    loading: state.loading,
    loadError: state.loadError,
    composerBody: state.composerBody,
    composerError: state.composerError,
    busyAction: state.busyAction,
    interaction: state.interaction,
    feedback: state.feedback,
    setLoadError,
    setComposerBody,
    setComposerError,
    setInteraction,
    setFeedback,
    submitTopLevelBody,
    submitReplyBody,
    submitEditBody,
    handleSubmitTopLevel,
    handleSubmitReply,
    handleSubmitEdit,
    handleConfirmDelete,
  };
}
