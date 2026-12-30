import type { DigestRecipeInput, KinloomServerPorts } from '@kinloom/core';
import type { RecipesRepository } from './recipesRepository.js';
import { isMissingRecipesTableError } from './runtimeContext.js';
import { RECIPES_DATABASE_NAMESPACE, RECIPES_PLUGIN_ID } from './schemas.js';
import { SqlRecipesRepository } from './sqlRecipesRepository.js';

export type { RecipesRepository };

export interface LoadRecentRecipesForDigestParams {
  readonly recipesRepository?: RecipesRepository | undefined;
  readonly pluginDatabaseFactory?: KinloomServerPorts['pluginDatabaseFactory'] | undefined;
  readonly windowStart: string;
  readonly windowEnd: string;
}

/**
 * Narrow recipes-owned facade for the weekly digest plugin to query recently created recipes.
 *
 * @remarks
 * Privacy state (raw vs. pre-filtered):
 * - Returns raw non-deleted recipe metadata (including `attributed_person_id`) within the
 *   requested `[windowStart, windowEnd]` window; living-person attribution redaction is enforced
 *   downstream by `compileWeeklyDigestFast` against the archive's `LivingTextGuard`.
 */
export async function loadRecentRecipesForDigest(
  params: LoadRecentRecipesForDigestParams
): Promise<DigestRecipeInput[]> {
  const recipesRepo: RecipesRepository | null =
    params.recipesRepository ??
    (params.pluginDatabaseFactory
      ? new SqlRecipesRepository(
          params.pluginDatabaseFactory.forPlugin(RECIPES_PLUGIN_ID, RECIPES_DATABASE_NAMESPACE)
        )
      : null);

  if (!recipesRepo) {
    return [];
  }

  try {
    const listedRecipes = await recipesRepo.listRecipes({
      sort: 'newest',
      limit: 25,
      offset: 0,
      include_facets: false,
    });
    return listedRecipes.items
      .map((item) => item.recipe)
      .filter(
        (recipe) =>
          recipe.deleted_at === null &&
          recipe.created_at >= params.windowStart &&
          recipe.created_at <= params.windowEnd
      )
      .map((recipe) => ({
        id: recipe.id,
        slug: recipe.slug,
        title: recipe.title,
        summary: recipe.summary,
        course: recipe.course,
        source_era: recipe.source_era,
        attributed_person_id: recipe.attributed_person_id,
        created_at: recipe.created_at,
      }));
  } catch (err) {
    if (!isMissingRecipesTableError(err)) {
      throw err;
    }
    return [];
  }
}
