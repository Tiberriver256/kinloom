import type { UiRecipeListResponse } from '../../lib/recipes/apiSchemas.js';
import type { UiCatalogSortOption } from '../../lib/recipes/catalogFilter.js';
import {
  type UiRecipeCourse,
  UiRecipeCourseSchema,
  type UiRecipeSummary,
} from '../../lib/recipes/schemas.js';

export const CATALOG_PAGE_SIZE = 24;
export const CATALOG_ERA_FETCH_LIMIT = 100;
export const CATALOG_SEARCH_DEBOUNCE_MS = 250;

export interface CatalogParamUpdates {
  readonly q?: string;
  readonly course?: string;
  readonly era?: string;
  readonly tag?: string;
  readonly ancestor?: string;
  readonly sort?: UiCatalogSortOption;
}

export function parseInitialCourse(raw: string | null): UiRecipeCourse | '' {
  const parsed = raw ? UiRecipeCourseSchema.safeParse(raw) : null;
  return parsed?.success ? parsed.data : '';
}

export function hasInitialSecondaryFilters(searchParams: URLSearchParams): boolean {
  return Boolean(
    searchParams.get('course') ||
      searchParams.get('era') ||
      searchParams.get('tag') ||
      searchParams.get('ancestor') ||
      (searchParams.get('sort') && searchParams.get('sort') !== 'most_starred')
  );
}

export function countSecondaryFilters(
  course: string,
  era: string,
  tag: string,
  ancestorId: string,
  sort: UiCatalogSortOption
): number {
  return (
    (course ? 1 : 0) +
    (era.trim() ? 1 : 0) +
    (tag ? 1 : 0) +
    (ancestorId ? 1 : 0) +
    (sort !== 'most_starred' ? 1 : 0)
  );
}

function setOrDeleteParam(params: URLSearchParams, key: string, value: string): void {
  if (value) {
    params.set(key, value);
  } else {
    params.delete(key);
  }
}

export function applyCatalogParamUpdates(
  searchParams: URLSearchParams,
  updates: CatalogParamUpdates
): URLSearchParams {
  const nextParams = new URLSearchParams(searchParams);
  if (updates.q !== undefined) {
    setOrDeleteParam(nextParams, 'q', updates.q.trim());
  }
  if (updates.course !== undefined) {
    setOrDeleteParam(nextParams, 'course', updates.course);
  }
  if (updates.era !== undefined) {
    setOrDeleteParam(nextParams, 'era', updates.era.trim());
  }
  if (updates.tag !== undefined) {
    setOrDeleteParam(nextParams, 'tag', updates.tag);
  }
  if (updates.ancestor !== undefined) {
    setOrDeleteParam(nextParams, 'ancestor', updates.ancestor);
  }
  if (updates.sort !== undefined) {
    setOrDeleteParam(nextParams, 'sort', updates.sort !== 'most_starred' ? updates.sort : '');
  }
  return nextParams;
}

export function mergeKnownEras(
  prev: readonly string[],
  recipes: readonly UiRecipeSummary[]
): readonly string[] {
  const merged = new Set(prev);
  for (const item of recipes) {
    const cleanEra = item.source_era.trim();
    if (cleanEra) {
      merged.add(cleanEra);
    }
  }
  return [...merged].sort((a, b) => a.localeCompare(b));
}

export function filterRecipesByEra(
  rawRecipes: readonly UiRecipeSummary[],
  normalizedEraFilter: string,
  totalCount: number,
  offset: number
): { readonly recipes: readonly UiRecipeSummary[]; readonly total: number } {
  if (!normalizedEraFilter) {
    return { recipes: rawRecipes, total: totalCount };
  }
  const eraMatched = rawRecipes.filter(
    (item) => item.source_era.trim().toLowerCase() === normalizedEraFilter
  );
  return {
    recipes: eraMatched.slice(offset, offset + CATALOG_PAGE_SIZE),
    total: eraMatched.length,
  };
}

export function applyOptimisticStarUpdate(
  prev: UiRecipeListResponse | null,
  recipeId: string,
  optimistic: { readonly star_count: number; readonly viewer_has_starred: boolean },
  removingFromFavorites: boolean
): UiRecipeListResponse | null {
  if (!prev) {
    return prev;
  }
  if (removingFromFavorites) {
    return {
      ...prev,
      recipes: prev.recipes.filter((item) => item.id !== recipeId),
      total: Math.max(0, prev.total - 1),
    };
  }
  return {
    ...prev,
    recipes: prev.recipes.map((item) =>
      item.id === recipeId
        ? {
            ...item,
            star_count: optimistic.star_count,
            viewer_has_starred: optimistic.viewer_has_starred,
          }
        : item
    ),
  };
}

export function applyConfirmedStarUpdate(
  prev: UiRecipeListResponse | null,
  recipeId: string,
  result: { readonly star_count: number; readonly viewer_has_starred: boolean }
): UiRecipeListResponse | null {
  if (!prev) {
    return prev;
  }
  return {
    ...prev,
    recipes: prev.recipes.map((item) =>
      item.id === recipeId
        ? { ...item, star_count: result.star_count, viewer_has_starred: result.viewer_has_starred }
        : item
    ),
  };
}

export function rollbackStarUpdate(
  prev: UiRecipeListResponse | null,
  recipe: UiRecipeSummary,
  prevStarState: { readonly star_count: number; readonly viewer_has_starred: boolean },
  removingFromFavorites: boolean,
  originalIndex: number
): UiRecipeListResponse | null {
  if (!prev) {
    return prev;
  }
  if (removingFromFavorites) {
    if (prev.recipes.some((item) => item.id === recipe.id)) {
      return prev;
    }
    const restored = [...prev.recipes];
    const insertAt = originalIndex >= 0 ? Math.min(originalIndex, restored.length) : restored.length;
    restored.splice(insertAt, 0, {
      ...recipe,
      star_count: prevStarState.star_count,
      viewer_has_starred: prevStarState.viewer_has_starred,
    });
    return { ...prev, recipes: restored, total: prev.total + 1 };
  }
  return applyConfirmedStarUpdate(prev, recipe.id, prevStarState);
}
