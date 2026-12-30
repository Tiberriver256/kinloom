import type React from 'react';
import { useCallback, useEffect, useMemo, useReducer } from 'react';
import { useNavigate } from 'react-router-dom';
import type { RecipesClient } from '../../adapters/recipesClient.js';
import type { ArchivalLightboxItem } from '../../components/ArchivalLightbox.js';
import { computeOptimisticStarState } from '../../lib/recipes/apiParsers.js';
import type { UiRecipeDetailResponse } from '../../lib/recipes/apiSchemas.js';
import type { RecipeScaleFactor } from '../../lib/recipes/culinaryMath.js';
import { UI_RECIPE_CARD_SIDE_LABELS } from '../../lib/recipes/schemas.js';
import { useKinloomPluginContext } from '../PluginContext.js';
import { formatRecipePhotoAlt } from './culinaryFormat.js';
import { useRecipesPlugin } from './RecipesContext.js';

const EMPTY_CHECKED_IDS: ReadonlySet<string> = new Set();

interface RecipeDetailScope {
  readonly client: RecipesClient;
  readonly slug: string | undefined;
}

interface RecipeDetailState {
  readonly scope: RecipeDetailScope;
  readonly detail: UiRecipeDetailResponse | null;
  readonly loading: boolean;
  readonly notFound: boolean;
  readonly error: string | null;
  readonly checkedIds: ReadonlySet<string>;
  readonly scaleFactor: RecipeScaleFactor;
  readonly confirmDeleteOpen: boolean;
  readonly deletingRecipe: boolean;
  readonly starPending: boolean;
  readonly starError: string | null;
}

type RecipeDetailAction =
  | {
      readonly type: 'load_success';
      readonly scope: RecipeDetailScope;
      readonly detail: UiRecipeDetailResponse | null;
    }
  | { readonly type: 'load_error'; readonly scope: RecipeDetailScope; readonly error: string }
  | {
      readonly type: 'set_detail';
      readonly scope: RecipeDetailScope;
      readonly updater: React.SetStateAction<UiRecipeDetailResponse | null>;
    }
  | { readonly type: 'set_comment_count'; readonly scope: RecipeDetailScope; readonly count: number }
  | { readonly type: 'set_error'; readonly scope: RecipeDetailScope; readonly error: string | null }
  | { readonly type: 'toggle_ingredient'; readonly scope: RecipeDetailScope; readonly id: string }
  | {
      readonly type: 'set_scale_factor';
      readonly scope: RecipeDetailScope;
      readonly scaleFactor: RecipeScaleFactor;
    }
  | { readonly type: 'set_confirm_delete_open'; readonly scope: RecipeDetailScope; readonly open: boolean }
  | { readonly type: 'set_star_error'; readonly scope: RecipeDetailScope; readonly starError: string | null }
  | {
      readonly type: 'star_start';
      readonly scope: RecipeDetailScope;
      readonly starCount: number;
      readonly starred: boolean;
    }
  | {
      readonly type: 'star_settled';
      readonly scope: RecipeDetailScope;
      readonly starCount: number;
      readonly starred: boolean;
      readonly error: string | null;
    }
  | { readonly type: 'delete_start'; readonly scope: RecipeDetailScope }
  | { readonly type: 'delete_settled'; readonly scope: RecipeDetailScope; readonly error: string | null };

function applyStarStateToDetail(
  prev: UiRecipeDetailResponse | null,
  starCount: number,
  starred: boolean
): UiRecipeDetailResponse | null {
  if (!prev) {
    return prev;
  }
  return {
    ...prev,
    viewer_has_starred: starred,
    recipe: {
      ...prev.recipe,
      star_count: starCount,
      viewer_has_starred: starred,
    },
  };
}

function createScopeBaseState(scope: RecipeDetailScope): RecipeDetailState {
  const hasSlug = Boolean(scope.slug);
  return {
    scope,
    detail: null,
    loading: hasSlug,
    notFound: !hasSlug,
    error: null,
    checkedIds: EMPTY_CHECKED_IDS,
    scaleFactor: 1,
    confirmDeleteOpen: false,
    deletingRecipe: false,
    starPending: false,
    starError: null,
  };
}

function alignStateToScope(state: RecipeDetailState, scope: RecipeDetailScope): RecipeDetailState {
  if (state.scope.client === scope.client && state.scope.slug === scope.slug) {
    return state;
  }
  return createScopeBaseState(scope);
}

function recipeDetailReducer(state: RecipeDetailState, action: RecipeDetailAction): RecipeDetailState {
  const aligned = alignStateToScope(state, action.scope);
  switch (action.type) {
    case 'load_success':
      return {
        ...aligned,
        detail: action.detail,
        notFound: action.detail === null,
        loading: false,
        error: null,
      };
    case 'load_error':
      return {
        ...aligned,
        loading: false,
        error: action.error,
      };
    case 'set_detail': {
      const nextDetail =
        typeof action.updater === 'function' ? action.updater(aligned.detail) : action.updater;
      return nextDetail === aligned.detail ? aligned : { ...aligned, detail: nextDetail };
    }
    case 'set_comment_count':
      if (!aligned.detail || aligned.detail.recipe.comment_count === action.count) {
        return aligned;
      }
      return {
        ...aligned,
        detail: {
          ...aligned.detail,
          recipe: { ...aligned.detail.recipe, comment_count: action.count },
        },
      };
    case 'set_error':
      return { ...aligned, error: action.error };
    case 'toggle_ingredient': {
      const next = new Set(aligned.checkedIds);
      if (next.has(action.id)) {
        next.delete(action.id);
      } else {
        next.add(action.id);
      }
      return { ...aligned, checkedIds: next };
    }
    case 'set_scale_factor':
      return { ...aligned, scaleFactor: action.scaleFactor };
    case 'set_confirm_delete_open':
      return { ...aligned, confirmDeleteOpen: action.open };
    case 'set_star_error':
      return { ...aligned, starError: action.starError };
    case 'star_start':
      return {
        ...aligned,
        starPending: true,
        starError: null,
        detail: applyStarStateToDetail(aligned.detail, action.starCount, action.starred),
      };
    case 'star_settled':
      return {
        ...aligned,
        starPending: false,
        starError: action.error,
        detail: applyStarStateToDetail(aligned.detail, action.starCount, action.starred),
      };
    case 'delete_start':
      return { ...aligned, deletingRecipe: true, error: null };
    case 'delete_settled':
      return {
        ...aligned,
        deletingRecipe: false,
        confirmDeleteOpen: false,
        error: action.error,
      };
  }
}

export function useRecipeDetail(slug: string | undefined, onResetSlug: () => void) {
  const navigate = useNavigate();
  const { client, basePath } = useRecipesPlugin();
  const { bundle, getDeceasedPersonById } = useKinloomPluginContext();
  const currentScope = useMemo<RecipeDetailScope>(() => ({ client, slug }), [client, slug]);

  const [rawState, dispatch] = useReducer(recipeDetailReducer, currentScope, createScopeBaseState);
  const state = alignStateToScope(rawState, currentScope);
  const { detail } = state;

  useEffect(() => {
    if (!slug) {
      return undefined;
    }
    const controller = new AbortController();
    let cancelled = false;
    onResetSlug();

    void client
      .getRecipe(slug, { signal: controller.signal })
      .then((res) => {
        if (cancelled) {
          return;
        }
        dispatch({ type: 'load_success', scope: currentScope, detail: res });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          dispatch({
            type: 'load_error',
            scope: currentScope,
            error: err instanceof Error ? err.message : 'Unable to load this recipe.',
          });
        }
      });

    return (): void => {
      cancelled = true;
      controller.abort();
    };
  }, [client, currentScope, slug, onResetSlug]);

  const setDetail = useCallback<React.Dispatch<React.SetStateAction<UiRecipeDetailResponse | null>>>(
    (updater) => {
      dispatch({ type: 'set_detail', scope: currentScope, updater });
    },
    [currentScope]
  );

  const setError = useCallback(
    (error: string | null) => {
      dispatch({ type: 'set_error', scope: currentScope, error });
    },
    [currentScope]
  );

  const setScaleFactor = useCallback(
    (scaleFactor: RecipeScaleFactor) => {
      dispatch({ type: 'set_scale_factor', scope: currentScope, scaleFactor });
    },
    [currentScope]
  );

  const setConfirmDeleteOpen = useCallback(
    (open: boolean) => {
      dispatch({ type: 'set_confirm_delete_open', scope: currentScope, open });
    },
    [currentScope]
  );

  const setStarError = useCallback(
    (starError: string | null) => {
      dispatch({ type: 'set_star_error', scope: currentScope, starError });
    },
    [currentScope]
  );

  const lightboxItems = useMemo<readonly ArchivalLightboxItem[]>(() => {
    if (!detail) {
      return [];
    }
    return detail.photos.map((photo) => {
      const sideLabel = UI_RECIPE_CARD_SIDE_LABELS[photo.card_side];
      const dimensions =
        photo.width !== null && photo.height !== null ? ` · ${photo.width}×${photo.height}` : '';
      const visibleCaption = photo.caption || sideLabel;
      return {
        id: photo.id,
        url: photo.url,
        alt: formatRecipePhotoAlt(detail.recipe.title, photo.card_side, visibleCaption),
        caption: visibleCaption,
        meta: `${sideLabel}${dimensions} · Uploaded by ${photo.uploaded_by_name}`,
      };
    });
  }, [detail]);

  const resolvedAncestor = useMemo(() => {
    const raw = detail?.recipe.attributed_person ?? null;
    if (!raw) {
      return null;
    }
    if (bundle) {
      const verified = getDeceasedPersonById(raw.id);
      return verified ? { id: verified.id, slug: verified.slug, full_name: verified.full_name } : null;
    }
    return raw;
  }, [detail, bundle, getDeceasedPersonById]);

  const toggleIngredient = useCallback(
    (id: string): void => {
      dispatch({ type: 'toggle_ingredient', scope: currentScope, id });
    },
    [currentScope]
  );

  const handleCommentCountChange = useCallback(
    (nextCount: number): void => {
      dispatch({ type: 'set_comment_count', scope: currentScope, count: nextCount });
    },
    [currentScope]
  );

  const canStarRecipe = Boolean(detail?.permissions.can_star && client.starRecipe && client.unstarRecipe);

  const handleToggleStar = async (): Promise<void> => {
    if (!detail || !canStarRecipe || !client.starRecipe || !client.unstarRecipe || state.starPending) {
      return;
    }
    const prevStarred = detail.viewer_has_starred;
    const prevCount = detail.recipe.star_count;
    const targetStarred = !prevStarred;
    const optimistic = computeOptimisticStarState(
      { star_count: prevCount, viewer_has_starred: prevStarred },
      targetStarred
    );

    dispatch({
      type: 'star_start',
      scope: currentScope,
      starCount: optimistic.star_count,
      starred: optimistic.viewer_has_starred,
    });

    try {
      const result = targetStarred
        ? await client.starRecipe(detail.recipe.slug)
        : await client.unstarRecipe(detail.recipe.slug);
      dispatch({
        type: 'star_settled',
        scope: currentScope,
        starCount: result.star_count,
        starred: result.viewer_has_starred,
        error: null,
      });
    } catch (err: unknown) {
      dispatch({
        type: 'star_settled',
        scope: currentScope,
        starCount: prevCount,
        starred: prevStarred,
        error: err instanceof Error ? err.message : 'Unable to update recipe star right now.',
      });
    }
  };

  const handleConfirmDeleteRecipe = async (): Promise<void> => {
    if (!detail || !client.deleteRecipe || state.deletingRecipe) {
      return;
    }
    dispatch({ type: 'delete_start', scope: currentScope });
    try {
      await client.deleteRecipe(detail.recipe.slug);
      dispatch({ type: 'delete_settled', scope: currentScope, error: null });
      void navigate(basePath);
    } catch (err: unknown) {
      dispatch({
        type: 'delete_settled',
        scope: currentScope,
        error: err instanceof Error ? err.message : 'Unable to delete this recipe.',
      });
    }
  };

  return {
    client,
    basePath,
    detail,
    setDetail,
    loading: state.loading,
    notFound: state.notFound,
    error: state.error,
    setError,
    checkedIds: state.checkedIds,
    scaleFactor: state.scaleFactor,
    setScaleFactor,
    confirmDeleteOpen: state.confirmDeleteOpen,
    setConfirmDeleteOpen,
    deletingRecipe: state.deletingRecipe,
    starPending: state.starPending,
    starError: state.starError,
    setStarError,
    lightboxItems,
    resolvedAncestor,
    canEditRecipe: Boolean(detail?.permissions.can_edit && client.updateRecipe),
    canDeleteRecipe: Boolean(detail?.permissions.can_delete && client.deleteRecipe),
    canManagePhotos: Boolean(detail?.permissions.can_upload && client.uploadRecipePhoto),
    canStarRecipe,
    toggleIngredient,
    handleCommentCountChange,
    handleToggleStar,
    handleConfirmDeleteRecipe,
  };
}
