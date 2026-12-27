import { compareRecipeCatalogEntries } from '@kinloom/core';
import type { UiRecipeListResponse } from './apiSchemas.js';
import type { UiRecipeCourse, UiRecipeDetail, UiRecipeSortMode } from './schemas.js';

export const DEFAULT_RECIPES_ROUTE_BASE = '/recipes';

export type UiCatalogSortOption = 'most_starred' | 'newest' | 'alpha';

export function normalizeCatalogSortMode(raw: string | null | undefined): UiCatalogSortOption {
  if (raw === 'newest' || raw === 'alpha' || raw === 'most_starred') {
    return raw;
  }
  return 'most_starred';
}

export interface RecipesListQueryParams {
  readonly q?: string | undefined;
  readonly course?: UiRecipeCourse | undefined;
  readonly tag?: string | undefined;
  readonly attributed_person_id?: string | undefined;
  readonly favorites?: boolean | undefined;
  readonly include_facets?: boolean | undefined;
  readonly sort?: UiRecipeSortMode | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export function buildRecipesListQueryString(params: RecipesListQueryParams = {}): string {
  const sp = new URLSearchParams();
  if (params.q && params.q.trim().length > 0) {
    sp.set('q', params.q.trim());
  }
  if (params.course) {
    sp.set('course', params.course);
  }
  if (params.tag && params.tag.trim().length > 0) {
    sp.set('tag', params.tag.trim().toLowerCase());
  }
  if (params.attributed_person_id && params.attributed_person_id.trim().length > 0) {
    sp.set('attributed_person_id', params.attributed_person_id.trim());
  }
  if (params.favorites) {
    sp.set('favorites', '1');
  }
  if (params.include_facets === false) {
    sp.set('include_facets', '0');
  }
  if (params.sort) {
    sp.set('sort', params.sort);
  }
  if (params.limit !== undefined) {
    sp.set('limit', String(Math.max(1, Math.min(100, Math.trunc(params.limit)))));
  }
  if (params.offset !== undefined && params.offset > 0) {
    sp.set('offset', String(Math.max(0, Math.trunc(params.offset))));
  }
  const encoded = sp.toString();
  return encoded.length > 0 ? `?${encoded}` : '';
}

/**
 * Pure static-mode catalog filter/sort/pagination helper matching server repository semantics.
 */
export function filterStaticRecipes(
  recipes: readonly UiRecipeDetail[],
  params: RecipesListQueryParams = {},
  showHomeWidget = true
): UiRecipeListResponse {
  let facets: { readonly courses: UiRecipeCourse[]; readonly tags: string[] };
  if (params.include_facets === false) {
    facets = { courses: [], tags: [] };
  } else {
    const courseSet = new Set<UiRecipeCourse>();
    const tagSet = new Set<string>();
    for (const recipe of recipes) {
      courseSet.add(recipe.course);
      for (const tag of recipe.tags) {
        tagSet.add(tag.toLowerCase());
      }
    }
    facets = {
      courses: [...courseSet].toSorted((a, b) => a.localeCompare(b)),
      tags: [...tagSet].toSorted((a, b) => a.localeCompare(b)),
    };
  }

  const needle = params.q?.trim().toLowerCase() ?? '';
  const tagFilter = params.tag?.trim().toLowerCase() ?? '';
  const filtered = recipes.filter((recipe) => {
    if (params.course && recipe.course !== params.course) {
      return false;
    }
    if (tagFilter && !recipe.tags.some((t) => t.toLowerCase() === tagFilter)) {
      return false;
    }
    const attributedPersonFilter = params.attributed_person_id?.trim() ?? '';
    if (attributedPersonFilter && recipe.attributed_person_id !== attributedPersonFilter) {
      return false;
    }
    if (params.favorites && !recipe.viewer_has_starred) {
      return false;
    }
    if (needle) {
      const hit =
        recipe.title.toLowerCase().includes(needle) ||
        recipe.summary.toLowerCase().includes(needle) ||
        recipe.provenance_note.toLowerCase().includes(needle) ||
        recipe.tags.some((t) => t.toLowerCase().includes(needle));
      if (!hit) {
        return false;
      }
    }
    return true;
  });

  const sort = params.sort ?? 'newest';
  const sorted = filtered.toSorted((a, b) => compareRecipeCatalogEntries(a, b, sort));

  const limit = Math.max(1, Math.min(100, Math.trunc(params.limit ?? 40)));
  const offset = Math.max(0, Math.trunc(params.offset ?? 0));
  const page = sorted.slice(offset, offset + limit);

  return {
    recipes: page,
    total: sorted.length,
    limit,
    offset,
    facets,
    display: { show_home_widget: showHomeWidget },
  };
}
