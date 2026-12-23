import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

export function useRecipeComments(
  recipeSlug: string,
  initialCommentCount: number,
  canCommentProp: boolean,
  onCommentCountChange?: (nextCount: number) => void
) {
  const { client } = useRecipesPlugin();

  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const replyInputRef = useRef<HTMLTextAreaElement | null>(null);
  const editInputRef = useRef<HTMLTextAreaElement | null>(null);
  const onCommentCountChangeRef = useRef(onCommentCountChange);
  useEffect(() => {
    onCommentCountChangeRef.current = onCommentCountChange;
  }, [onCommentCountChange]);

  const [comments, setComments] = useState<readonly UiRecipeComment[]>([]);
  const [loadedCommentCount, setLoadedCommentCount] = useState<number | null>(null);
  const [serverCanCommentOverride, setServerCanCommentOverride] = useState<boolean | null>(null);
  const [prevCanCommentProp, setPrevCanCommentProp] = useState<boolean>(canCommentProp);
  const [loading, setLoading] = useState<boolean>(Boolean(client.listRecipeComments));
  const [loadError, setLoadError] = useState<string | null>(null);

  const [composerBody, setComposerBody] = useState<string>('');
  const [composerError, setComposerError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<boolean>(false);
  const [interaction, setInteraction] = useState<CommentInteractionState>({ kind: 'idle' });
  const [feedback, setFeedback] = useState<CommentFeedbackBanner | null>(null);

  if (prevCanCommentProp !== canCommentProp) {
    setPrevCanCommentProp(canCommentProp);
    setServerCanCommentOverride(null);
  }

  const commentCount = loadedCommentCount ?? initialCommentCount;
  const serverCanComment = serverCanCommentOverride ?? canCommentProp;

  const syncCount = useCallback((nextCount: number) => {
    setLoadedCommentCount(nextCount);
    onCommentCountChangeRef.current?.(nextCount);
  }, []);

  useEffect(() => {
    setServerCanCommentOverride(null);
    if (!client.listRecipeComments) {
      setComments([]);
      setLoadedCommentCount(null);
      setLoading(false);
      return undefined;
    }

    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setInteraction({ kind: 'idle' });
    setFeedback(null);
    setComposerError(null);

    void client
      .listRecipeComments(recipeSlug, { signal: controller.signal })
      .then((res) => {
        if (cancelled) {
          return;
        }
        if (res === null) {
          setComments([]);
          syncCount(0);
        } else {
          setComments(res.comments);
          syncCount(res.comment_count ?? countActiveRecipeComments(res.comments));
          if (res.permissions) {
            setServerCanCommentOverride(res.permissions.can_comment);
          }
        }
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLoadError(formatCommentError(err, 'Unable to load recipe discussion right now.'));
          setLoading(false);
        }
      });

    return (): void => {
      cancelled = true;
      controller.abort();
    };
  }, [client, recipeSlug, syncCount]);

  const threads = useMemo(() => groupRecipeCommentThreads(comments), [comments]);
  const canPostComment = Boolean(serverCanComment && client.createRecipeComment);

  const submitTopLevelBody = async (): Promise<void> => {
    if (!canPostComment || !client.createRecipeComment || busyAction) {
      return;
    }
    const validated = validateRecipeCommentBody(composerBody);
    if (!validated.ok) {
      setComposerError(validated.error);
      composerRef.current?.focus();
      return;
    }
    setBusyAction(true);
    setComposerError(null);
    setFeedback(null);
    try {
      const created = await client.createRecipeComment(recipeSlug, {
        body_md: validated.body_md,
        parent_comment_id: null,
      });
      setComments((prev) => [...prev, created.comment]);
      syncCount(created.comment_count);
      setComposerBody('');
      setFeedback({ tone: 'success', message: 'Comment posted.' });
    } catch (err: unknown) {
      setFeedback({ tone: 'error', message: formatCommentError(err, 'Unable to post comment.') });
    } finally {
      setBusyAction(false);
    }
  };

  const submitReplyBody = async (): Promise<void> => {
    if (!canPostComment || !client.createRecipeComment || busyAction || interaction.kind !== 'replying') {
      return;
    }
    const validated = validateRecipeCommentBody(interaction.body);
    if (!validated.ok) {
      setInteraction({ ...interaction, error: validated.error });
      replyInputRef.current?.focus();
      return;
    }
    setBusyAction(true);
    setFeedback(null);
    try {
      const created = await client.createRecipeComment(recipeSlug, {
        body_md: validated.body_md,
        parent_comment_id: interaction.parentId,
      });
      setComments((prev) => [...prev, created.comment]);
      syncCount(created.comment_count);
      setInteraction({ kind: 'idle' });
      setFeedback({ tone: 'success', message: 'Reply posted.' });
    } catch (err: unknown) {
      setFeedback({ tone: 'error', message: formatCommentError(err, 'Unable to post reply.') });
    } finally {
      setBusyAction(false);
    }
  };

  const submitEditBody = async (): Promise<void> => {
    if (!client.updateRecipeComment || busyAction || interaction.kind !== 'editing') {
      return;
    }
    const validated = validateRecipeCommentBody(interaction.body);
    if (!validated.ok) {
      setInteraction({ ...interaction, error: validated.error });
      editInputRef.current?.focus();
      return;
    }
    setBusyAction(true);
    setFeedback(null);
    try {
      const updated = await client.updateRecipeComment(recipeSlug, interaction.commentId, {
        body_md: validated.body_md,
      });
      setComments((prev) => prev.map((c) => (c.id === updated.comment.id ? updated.comment : c)));
      setInteraction({ kind: 'idle' });
      setFeedback({ tone: 'success', message: 'Comment updated.' });
    } catch (err: unknown) {
      setFeedback({ tone: 'error', message: formatCommentError(err, 'Unable to update comment.') });
    } finally {
      setBusyAction(false);
    }
  };

  const handleConfirmDelete = async (): Promise<void> => {
    if (!client.deleteRecipeComment || busyAction || interaction.kind !== 'confirm_delete') {
      return;
    }
    const target = interaction.comment;
    setBusyAction(true);
    setFeedback(null);
    try {
      await client.deleteRecipeComment(recipeSlug, target.id);
      const refreshed = client.listRecipeComments ? await client.listRecipeComments(recipeSlug) : null;
      const nextComments = refreshed ? refreshed.comments : pruneDeletedCommentLocally(comments, target);
      const nextCount = refreshed?.comment_count ?? countActiveRecipeComments(nextComments);
      setComments(nextComments);
      syncCount(nextCount);
      setInteraction({ kind: 'idle' });
      setFeedback({ tone: 'success', message: 'Comment removed.' });
    } catch (err: unknown) {
      setInteraction({ kind: 'idle' });
      setFeedback({ tone: 'error', message: formatCommentError(err, 'Unable to delete comment.') });
    } finally {
      setBusyAction(false);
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
    loading,
    loadError,
    composerBody,
    composerError,
    busyAction,
    interaction,
    feedback,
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
