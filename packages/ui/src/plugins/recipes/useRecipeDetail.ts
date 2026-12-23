import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ArchivalLightboxItem } from '../../components/ArchivalLightbox.js';
import { computeOptimisticStarState } from '../../lib/recipes/apiParsers.js';
import type { UiRecipeDetailResponse } from '../../lib/recipes/apiSchemas.js';
import type { RecipeScaleFactor } from '../../lib/recipes/culinaryMath.js';
import { UI_RECIPE_CARD_SIDE_LABELS } from '../../lib/recipes/schemas.js';
import { useKinloomPluginContext } from '../PluginContext.js';
import { formatRecipePhotoAlt } from './culinaryFormat.js';
import { useRecipesPlugin } from './RecipesContext.js';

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

export function useRecipeDetail(slug: string | undefined, onResetSlug: () => void) {
  const navigate = useNavigate();
  const { client, basePath } = useRecipesPlugin();
  const { bundle, getDeceasedPersonById } = useKinloomPluginContext();

  const [detail, setDetail] = useState<UiRecipeDetailResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [notFound, setNotFound] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [scaleFactor, setScaleFactor] = useState<RecipeScaleFactor>(1);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState<boolean>(false);
  const [deletingRecipe, setDeletingRecipe] = useState<boolean>(false);
  const [starPending, setStarPending] = useState<boolean>(false);
  const [starError, setStarError] = useState<string | null>(null);

  useEffect(() => {
    if (!slug) {
      setNotFound(true);
      setLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
    setNotFound(false);
    setError(null);
    setCheckedIds(new Set());
    setScaleFactor(1);
    setStarPending(false);
    setStarError(null);
    onResetSlug();

    void client
      .getRecipe(slug, { signal: controller.signal })
      .then((res) => {
        if (cancelled) {
          return;
        }
        setNotFound(res === null);
        setDetail(res);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load this recipe.');
          setLoading(false);
        }
      });

    return (): void => {
      cancelled = true;
      controller.abort();
    };
  }, [client, slug, onResetSlug]);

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

  const toggleIngredient = useCallback((id: string): void => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const handleCommentCountChange = useCallback((nextCount: number): void => {
    setDetail((prev) =>
      prev && prev.recipe.comment_count !== nextCount
        ? { ...prev, recipe: { ...prev.recipe, comment_count: nextCount } }
        : prev
    );
  }, []);

  const canStarRecipe = Boolean(detail?.permissions.can_star && client.starRecipe && client.unstarRecipe);

  const handleToggleStar = async (): Promise<void> => {
    if (!detail || !canStarRecipe || !client.starRecipe || !client.unstarRecipe || starPending) {
      return;
    }
    const prevStarred = detail.viewer_has_starred;
    const prevCount = detail.recipe.star_count;
    const targetStarred = !prevStarred;
    const optimistic = computeOptimisticStarState(
      { star_count: prevCount, viewer_has_starred: prevStarred },
      targetStarred
    );

    setStarPending(true);
    setStarError(null);
    setDetail((prev) => applyStarStateToDetail(prev, optimistic.star_count, optimistic.viewer_has_starred));

    try {
      const result = targetStarred
        ? await client.starRecipe(detail.recipe.slug)
        : await client.unstarRecipe(detail.recipe.slug);
      setDetail((prev) => applyStarStateToDetail(prev, result.star_count, result.viewer_has_starred));
    } catch (err: unknown) {
      setDetail((prev) => applyStarStateToDetail(prev, prevCount, prevStarred));
      setStarError(err instanceof Error ? err.message : 'Unable to update recipe star right now.');
    } finally {
      setStarPending(false);
    }
  };

  const handleConfirmDeleteRecipe = async (): Promise<void> => {
    if (!detail || !client.deleteRecipe || deletingRecipe) {
      return;
    }
    setDeletingRecipe(true);
    setError(null);
    try {
      await client.deleteRecipe(detail.recipe.slug);
      setConfirmDeleteOpen(false);
      void navigate(basePath);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to delete this recipe.');
      setConfirmDeleteOpen(false);
    } finally {
      setDeletingRecipe(false);
    }
  };

  return {
    client,
    basePath,
    detail,
    setDetail,
    loading,
    notFound,
    error,
    setError,
    checkedIds,
    scaleFactor,
    setScaleFactor,
    confirmDeleteOpen,
    setConfirmDeleteOpen,
    deletingRecipe,
    starPending,
    starError,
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
