import type { KinloomServerPluginContext } from '@kinloom/core';
import { randomBytes, toHex } from '../../crypto.js';
import { KinloomHttpError } from '../../errors.js';
import { decodeSegment, jsonResponse, readJsonBody } from '../../http/httpPrimitives.js';
import {
  assertCanDeleteRecipe,
  canCreateOrEditRecipe,
  canStarRecipe,
  computeRecipePermissions,
  requireRecipeWriteActor,
  requireSignedInRecipeMember,
} from './permissions.js';
import {
  type PublicRecipeAncestorRef,
  type PublicRecipeDetail,
  parseOptionalIntParam,
  resolveDeceasedAncestorRefs,
  toPublicRecipeDetail,
  toPublicRecipePhoto,
  toPublicRecipeSummary,
} from './presenters.js';
import { clampRecipeListPagination, type RecipesRepository } from './recipesRepository.js';
import type { RecipesRuntimeContext } from './runtimeContext.js';
import {
  assertDeceasedRecipeAttribution,
  CreateRecipeInputSchema,
  deriveRecipeActorKey,
  type RecipeCourse,
  RecipeCourseSchema,
  type RecipeRecord,
  type RecipeSortMode,
  RecipeSortModeSchema,
  redactLivingRecipeAttribution,
  UpdateRecipeInputSchema,
} from './schemas.js';

async function buildPublicRecipeDetail(
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository,
  recipe: RecipeRecord
): Promise<PublicRecipeDetail> {
  const [livingIds, viewerActorKey] = await Promise.all([
    ctx.ports.repository.getLivingPersonIds(),
    deriveRecipeActorKey(ctx.principal),
  ]);
  const safeRecipe = redactLivingRecipeAttribution(recipe, livingIds);
  const ancestorRefs =
    safeRecipe.attributed_person_id !== null
      ? await resolveDeceasedAncestorRefs([safeRecipe.attributed_person_id], ctx.ports.repository, livingIds)
      : new Map<string, PublicRecipeAncestorRef>();
  const ancestorRef =
    safeRecipe.attributed_person_id !== null
      ? (ancestorRefs.get(safeRecipe.attributed_person_id) ?? null)
      : null;
  const viewerHasStarred = viewerActorKey ? await repo.hasActorStarred(recipe.id, viewerActorKey) : false;
  return toPublicRecipeDetail(safeRecipe, viewerHasStarred, ancestorRef);
}

// GET /api/plugins/recipes (catalog browse/search/filter/pagination)
export async function handleListRecipes(
  runtime: RecipesRuntimeContext,
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository
): Promise<Response> {
  const sp = ctx.url.searchParams;
  const rawCourse = (sp.get('course') ?? sp.get('category'))?.trim() || undefined;
  let course: RecipeCourse | undefined;
  if (rawCourse !== undefined) {
    const parsedCourse = RecipeCourseSchema.safeParse(rawCourse);
    if (!parsedCourse.success) {
      throw new KinloomHttpError(400, 'VALIDATION_ERROR', `Invalid recipe course '${rawCourse}'.`);
    }
    course = parsedCourse.data;
  }

  const rawSort = sp.get('sort')?.trim() || undefined;
  let sort: RecipeSortMode | undefined;
  if (rawSort !== undefined) {
    const parsedSort = RecipeSortModeSchema.safeParse(rawSort);
    if (!parsedSort.success) {
      throw new KinloomHttpError(400, 'VALIDATION_ERROR', `Invalid recipe sort '${rawSort}'.`);
    }
    sort = parsedSort.data;
  }

  const rawLimit = parseOptionalIntParam(sp.get('limit'), 'limit', 1, 100);
  const rawOffset = parseOptionalIntParam(sp.get('offset'), 'offset', 0, 100_000);
  const pagination = clampRecipeListPagination(rawLimit, rawOffset);

  const q = sp.get('q')?.trim() || undefined;
  const era = sp.get('era')?.trim() || undefined;
  const tag = sp.get('tag')?.trim().toLowerCase() || undefined;
  const attributedPersonId = sp.get('attributed_person_id')?.trim() || undefined;
  const favoritesRequested = sp.get('favorites') === '1' || sp.get('favorites') === 'true';
  const rawIncludeFacets = sp.get('include_facets')?.trim().toLowerCase();
  const includeFacets = rawIncludeFacets !== '0' && rawIncludeFacets !== 'false';

  const [livingIds, viewerActorKey, settings] = await Promise.all([
    ctx.ports.repository.getLivingPersonIds(),
    deriveRecipeActorKey(ctx.principal),
    runtime.resolveRuntimeSettings(ctx.ports),
  ]);

  const catalogPermissions = {
    can_create: canCreateOrEditRecipe(ctx.principal, settings),
    can_star: canStarRecipe(ctx.principal, settings),
  };

  if (favoritesRequested && viewerActorKey === null) {
    const facets = includeFacets ? await repo.getCatalogFacets() : { courses: [], tags: [] };
    return jsonResponse({
      recipes: [],
      total: 0,
      limit: pagination.limit,
      offset: pagination.offset,
      facets,
      display: { show_home_widget: settings.show_home_widget },
      permissions: catalogPermissions,
    });
  }

  const result = await repo.listRecipes({
    q,
    course,
    era,
    tag,
    attributed_person_id: attributedPersonId,
    favorites_for_actor_key: favoritesRequested ? (viewerActorKey ?? undefined) : undefined,
    viewer_actor_key: viewerActorKey ?? undefined,
    sort,
    limit: pagination.limit,
    offset: pagination.offset,
    exclude_living_person_ids: livingIds,
    include_facets: includeFacets,
  });

  const ancestorIds: string[] = [];
  for (const item of result.items) {
    if (item.recipe.attributed_person_id !== null) {
      ancestorIds.push(item.recipe.attributed_person_id);
    }
  }
  const ancestorRefs = await resolveDeceasedAncestorRefs(ancestorIds, ctx.ports.repository, livingIds);

  const recipes = result.items.map((item) => {
    const safeRecipe = redactLivingRecipeAttribution(item.recipe, livingIds);
    const ref =
      safeRecipe.attributed_person_id !== null
        ? (ancestorRefs.get(safeRecipe.attributed_person_id) ?? null)
        : null;
    return toPublicRecipeSummary(safeRecipe, item.viewer_has_starred, ref);
  });

  return jsonResponse({
    recipes,
    total: result.total,
    limit: pagination.limit,
    offset: pagination.offset,
    facets: result.facets,
    display: { show_home_widget: settings.show_home_widget },
    permissions: catalogPermissions,
  });
}

// GET /api/plugins/recipes/by-person/:personId
export async function handleListRecipesByPerson(
  runtime: RecipesRuntimeContext,
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository,
  rawPersonId: string | undefined
): Promise<Response> {
  const personId = decodeSegment(rawPersonId).trim();
  if (!personId) {
    throw new KinloomHttpError(400, 'VALIDATION_ERROR', 'Missing person ID.');
  }
  const sp = ctx.url.searchParams;
  const rawLimit = parseOptionalIntParam(sp.get('limit'), 'limit', 1, 100);
  const rawOffset = parseOptionalIntParam(sp.get('offset'), 'offset', 0, 100_000);
  const pagination = clampRecipeListPagination(rawLimit ?? 12, rawOffset);

  const [livingIds, viewerActorKey, settings] = await Promise.all([
    ctx.ports.repository.getLivingPersonIds(),
    deriveRecipeActorKey(ctx.principal),
    runtime.resolveRuntimeSettings(ctx.ports),
  ]);
  const personPermissions = { can_star: canStarRecipe(ctx.principal, settings) };

  if (livingIds.has(personId)) {
    return jsonResponse({
      person_id: personId,
      recipes: [],
      total: 0,
      permissions: personPermissions,
    });
  }

  const ancestorRefs = await resolveDeceasedAncestorRefs([personId], ctx.ports.repository, livingIds);
  const ancestorRef = ancestorRefs.get(personId) ?? null;
  if (!ancestorRef) {
    return jsonResponse({
      person_id: personId,
      recipes: [],
      total: 0,
      permissions: personPermissions,
    });
  }

  const result = await repo.listRecipes({
    attributed_person_id: personId,
    viewer_actor_key: viewerActorKey ?? undefined,
    sort: 'stars',
    limit: pagination.limit,
    offset: pagination.offset,
    exclude_living_person_ids: livingIds,
    include_facets: false,
  });

  const recipes = result.items.map((item) =>
    toPublicRecipeSummary(
      redactLivingRecipeAttribution(item.recipe, livingIds),
      item.viewer_has_starred,
      ancestorRef
    )
  );

  return jsonResponse({
    person_id: personId,
    recipes,
    total: result.total,
    permissions: personPermissions,
  });
}

// GET /api/plugins/recipes/:slugOrId
export async function handleGetRecipeDetail(
  runtime: RecipesRuntimeContext,
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository,
  rawSlugOrId: string | undefined
): Promise<Response> {
  const slugOrId = decodeSegment(rawSlugOrId).trim();
  if (!slugOrId) {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', 'Recipe not found.');
  }
  const found = await repo.getRecipeBySlugOrId(slugOrId);
  if (!found) {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
  }

  const [livingIds, viewerActorKey, photos, settings] = await Promise.all([
    ctx.ports.repository.getLivingPersonIds(),
    deriveRecipeActorKey(ctx.principal),
    repo.listPhotosForRecipe(found.id),
    runtime.resolveRuntimeSettings(ctx.ports),
  ]);

  const safeRecipe = redactLivingRecipeAttribution(found, livingIds);
  const ancestorRefs =
    safeRecipe.attributed_person_id !== null
      ? await resolveDeceasedAncestorRefs([safeRecipe.attributed_person_id], ctx.ports.repository, livingIds)
      : new Map<string, PublicRecipeAncestorRef>();
  const ancestorRef =
    safeRecipe.attributed_person_id !== null
      ? (ancestorRefs.get(safeRecipe.attributed_person_id) ?? null)
      : null;

  const viewerHasStarred = viewerActorKey ? await repo.hasActorStarred(found.id, viewerActorKey) : false;
  const permissions = computeRecipePermissions(ctx.principal, found, settings);

  return jsonResponse({
    recipe: toPublicRecipeDetail(safeRecipe, viewerHasStarred, ancestorRef),
    photos: photos.map(toPublicRecipePhoto),
    viewer_has_starred: viewerHasStarred,
    permissions,
    media_limits: {
      max_photo_mb: settings.max_photo_mb,
      max_photos_per_recipe: settings.max_photos_per_recipe,
    },
  });
}

// POST /api/plugins/recipes (create structured recipe)
export async function handleCreateRecipe(
  runtime: RecipesRuntimeContext,
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository
): Promise<Response> {
  const settings = await runtime.resolveRuntimeSettings(ctx.ports);
  const actor = requireRecipeWriteActor(ctx, settings);

  const parsed = CreateRecipeInputSchema.parse(await readJsonBody(ctx.request));
  const verifiedPersonId = await assertDeceasedRecipeAttribution(
    parsed.attributed_person_id,
    ctx.ports.repository
  );

  const recipeId = `rec_${toHex(randomBytes(8))}`;
  const created = await repo.createRecipe({
    id: recipeId,
    data: {
      ...parsed,
      attributed_person_id: verifiedPersonId,
    },
    actor,
    nowIso: ctx.ports.clock.nowIso(),
  });

  const publicRecipe = await buildPublicRecipeDetail(ctx, repo, created);
  const permissions = computeRecipePermissions(ctx.principal, created, settings);
  return jsonResponse(
    {
      recipe: publicRecipe,
      permissions,
    },
    201
  );
}

// PUT / PATCH /api/plugins/recipes/:slugOrId
export async function handleUpdateRecipe(
  runtime: RecipesRuntimeContext,
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository,
  rawSlugOrId: string | undefined
): Promise<Response> {
  const slugOrId = decodeSegment(rawSlugOrId).trim();
  const settings = await runtime.resolveRuntimeSettings(ctx.ports);
  const actor = requireRecipeWriteActor(ctx, settings);

  const existing = slugOrId ? await repo.getRecipeBySlugOrId(slugOrId) : null;
  if (!existing) {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
  }

  const parsed = UpdateRecipeInputSchema.parse(await readJsonBody(ctx.request));
  const verifiedPersonId = await assertDeceasedRecipeAttribution(
    parsed.attributed_person_id,
    ctx.ports.repository
  );

  const outcome = await repo.updateRecipe({
    id: existing.id,
    data: {
      ...parsed,
      attributed_person_id: verifiedPersonId,
    },
    actor,
    nowIso: ctx.ports.clock.nowIso(),
  });

  switch (outcome.kind) {
    case 'not_found':
      throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
    case 'slug_conflict':
      throw new KinloomHttpError(
        409,
        'RECIPE_SLUG_CONFLICT',
        `Recipe slug '${outcome.slug}' is already in use.`
      );
    case 'conflict': {
      const publicServerRecipe = await buildPublicRecipeDetail(ctx, repo, outcome.server_recipe);
      throw new KinloomHttpError(
        409,
        'RECIPE_VERSION_CONFLICT',
        'This recipe was updated by another archive member. Reload the latest version before saving.',
        {
          expected_version: outcome.expected_version,
          server_version: outcome.server_version,
          server_updated_at: outcome.server_recipe.updated_at,
          server_updated_by_name: outcome.server_recipe.updated_by_name,
          server_recipe: publicServerRecipe,
        }
      );
    }
    case 'updated': {
      const publicRecipe = await buildPublicRecipeDetail(ctx, repo, outcome.recipe);
      const permissions = computeRecipePermissions(ctx.principal, outcome.recipe, settings);
      return jsonResponse({
        recipe: publicRecipe,
        permissions,
      });
    }
    default: {
      const _exhaustive: never = outcome;
      return _exhaustive;
    }
  }
}

// DELETE /api/plugins/recipes/:slugOrId (soft-delete by owner or admin)
export async function handleDeleteRecipe(
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository,
  rawSlugOrId: string | undefined
): Promise<Response> {
  const actor = requireSignedInRecipeMember(ctx, 'Only signed-in family archive members may delete recipes.');
  const slugOrId = decodeSegment(rawSlugOrId).trim();
  const recipe = slugOrId ? await repo.getRecipeBySlugOrId(slugOrId) : null;
  if (!recipe) {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
  }
  assertCanDeleteRecipe(ctx, actor, recipe);

  const deleted = await repo.softDeleteRecipe(recipe.id, ctx.ports.clock.nowIso(), {
    id: actor.id,
    name: actor.name,
  });
  if (!deleted) {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
  }
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
}
