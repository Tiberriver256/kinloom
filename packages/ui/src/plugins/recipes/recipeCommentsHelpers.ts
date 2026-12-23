import type React from 'react';
import type { UiRecipeComment } from '../../lib/recipes/comments.js';

export type CommentInteractionState =
  | { readonly kind: 'idle' }
  | {
      readonly kind: 'replying';
      readonly parentId: string;
      readonly parentAuthorName: string;
      readonly body: string;
      readonly error: string | null;
    }
  | {
      readonly kind: 'editing';
      readonly commentId: string;
      readonly body: string;
      readonly error: string | null;
    }
  | {
      readonly kind: 'confirm_delete';
      readonly comment: UiRecipeComment;
      readonly hasActiveReplies: boolean;
    };

export interface CommentFeedbackBanner {
  readonly tone: 'success' | 'error';
  readonly message: string;
}

export function isCommentSubmitShortcut(event: React.KeyboardEvent<HTMLTextAreaElement>): boolean {
  return (event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.nativeEvent.isComposing;
}

export function pruneDeletedCommentLocally(
  comments: readonly UiRecipeComment[],
  deletedComment: UiRecipeComment
): readonly UiRecipeComment[] {
  const hasActiveChild =
    deletedComment.depth === 0 &&
    comments.some((c) => c.parent_comment_id === deletedComment.id && !c.deleted);

  const next = comments
    .map((item) => {
      if (item.id !== deletedComment.id) {
        return item;
      }
      if (!hasActiveChild) {
        return null;
      }
      return {
        ...item,
        deleted: true,
        deleted_by_role: item.can_edit ? ('author' as const) : ('admin' as const),
        author_name: null,
        author_key: null,
        body_md: '',
        edited_at: null,
        can_edit: false,
        can_delete: false,
      };
    })
    .filter((item): item is UiRecipeComment => item !== null);

  if (deletedComment.depth === 1 && deletedComment.parent_comment_id) {
    const parentId = deletedComment.parent_comment_id;
    const parentStillHasActiveReplies = next.some((c) => c.parent_comment_id === parentId && !c.deleted);
    if (!parentStillHasActiveReplies) {
      return next.filter((c) => !(c.id === parentId && c.deleted));
    }
  }
  return next;
}
