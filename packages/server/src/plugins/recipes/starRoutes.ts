import type { KinloomServerPluginContext } from '@kinloom/core';
import { KinloomHttpError } from '../../errors.js';
import { decodeSegment, jsonResponse } from '../../http/httpPrimitives.js';
import { requireRecipeStarActorKey } from './permissions.js';
import type { RecipesRepository } from './recipesRepository.js';
import type { RecipesRuntimeContext } from './runtimeContext.js';

// POST /api/plugins/recipes/:slugOrId/star (idempotent star)
export async function handleStarRecipe(
  runtime: RecipesRuntimeContext,
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository,
  rawSlugOrId: string | undefined
): Promise<Response> {
  const settings = await runtime.resolveRuntimeSettings(ctx.ports);
  const actorKey = await requireRecipeStarActorKey(ctx, settings);

  const slugOrId = decodeSegment(rawSlugOrId).trim();
  const recipe = slugOrId ? await repo.getRecipeBySlugOrId(slugOrId) : null;
  if (!recipe) {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
  }

  const outcome = await repo.starRecipe(recipe.id, actorKey, ctx.ports.clock.nowIso());
  if (outcome.kind === 'not_found') {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
  }
  return jsonResponse({
    recipe_id: outcome.recipe_id,
    star_count: outcome.star_count,
    viewer_has_starred: true,
  });
}

// DELETE /api/plugins/recipes/:slugOrId/star (idempotent unstar)
export async function handleUnstarRecipe(
  runtime: RecipesRuntimeContext,
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository,
  rawSlugOrId: string | undefined
): Promise<Response> {
  const settings = await runtime.resolveRuntimeSettings(ctx.ports);
  const actorKey = await requireRecipeStarActorKey(ctx, settings);

  const slugOrId = decodeSegment(rawSlugOrId).trim();
  const recipe = slugOrId ? await repo.getRecipeBySlugOrId(slugOrId) : null;
  if (!recipe) {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
  }

  const outcome = await repo.unstarRecipe(recipe.id, actorKey);
  if (outcome.kind === 'not_found') {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
  }
  return jsonResponse({
    recipe_id: outcome.recipe_id,
    star_count: outcome.star_count,
    viewer_has_starred: false,
  });
}
