import type { KinloomServerPluginContext } from '@kinloom/core';
import { randomBytes, toHex } from '../../crypto.js';
import { KinloomHttpError } from '../../errors.js';
import { decodeSegment, jsonResponse, readJsonBody } from '../../http/httpPrimitives.js';
import {
  assertCanEditRecipeComment,
  canCommentOnRecipe,
  requireRecipeCommentActor,
  requireSignedInRecipeUser,
  resolveCommentDeleteRole,
} from './permissions.js';
import type { RecipesRepository } from './recipesRepository.js';
import type { RecipesRuntimeContext } from './runtimeContext.js';
import { CreateRecipeCommentSchema, toPublicRecipeComment, UpdateRecipeCommentSchema } from './schemas.js';

// GET /api/plugins/recipes/:slugOrId/comments
export async function handleListRecipeComments(
  runtime: RecipesRuntimeContext,
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository,
  rawSlugOrId: string | undefined
): Promise<Response> {
  const slugOrId = decodeSegment(rawSlugOrId).trim();
  if (!slugOrId) {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', 'Recipe not found.');
  }
  const recipe = await repo.getRecipeBySlugOrId(slugOrId);
  if (!recipe) {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
  }
  const [comments, settings] = await Promise.all([
    repo.listCommentsForRecipe(recipe.id),
    runtime.resolveRuntimeSettings(ctx.ports),
  ]);
  return jsonResponse({
    recipe_id: recipe.id,
    comments: comments.map((comment) => toPublicRecipeComment(comment, ctx.principal)),
    comment_count: recipe.comment_count,
    permissions: {
      can_comment: canCommentOnRecipe(ctx.principal, settings),
    },
  });
}

// POST /api/plugins/recipes/:slugOrId/comments (create top-level comment or depth-1 reply)
export async function handleCreateRecipeComment(
  runtime: RecipesRuntimeContext,
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository,
  rawSlugOrId: string | undefined
): Promise<Response> {
  const settings = await runtime.resolveRuntimeSettings(ctx.ports);
  const actor = await requireRecipeCommentActor(ctx, settings);

  const slugOrId = decodeSegment(rawSlugOrId).trim();
  const recipe = slugOrId ? await repo.getRecipeBySlugOrId(slugOrId) : null;
  if (!recipe) {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
  }

  const parsed = CreateRecipeCommentSchema.parse(await readJsonBody(ctx.request));
  const commentId = `cmt_${toHex(randomBytes(8))}`;
  const outcome = await repo.addComment({
    id: commentId,
    recipe_id: recipe.id,
    parent_comment_id: parsed.parent_comment_id,
    author_id: actor.id,
    author_key: actor.key,
    author_name: actor.name,
    body_md: parsed.body_md,
    nowIso: ctx.ports.clock.nowIso(),
  });

  switch (outcome.kind) {
    case 'recipe_not_found':
      throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
    case 'parent_not_found':
      throw new KinloomHttpError(
        400,
        'INVALID_PARENT_COMMENT',
        'Parent comment does not exist on this recipe or has been removed.'
      );
    case 'max_depth_exceeded':
      throw new KinloomHttpError(
        400,
        'MAX_THREAD_DEPTH_EXCEEDED',
        'Replies cannot be nested more than one level deep.'
      );
    case 'created':
      return jsonResponse(
        {
          comment: toPublicRecipeComment(outcome.comment, ctx.principal),
          comment_count: outcome.comment_count,
        },
        201
      );
    default: {
      const _exhaustive: never = outcome;
      return _exhaustive;
    }
  }
}

// PATCH /api/plugins/recipes/:slugOrId/comments/:commentId (owner-only edit)
export async function handleUpdateRecipeComment(
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository,
  rawSlugOrId: string | undefined,
  rawCommentId: string | undefined
): Promise<Response> {
  const actor = requireSignedInRecipeUser(
    ctx,
    'Only signed-in family archive members may edit recipe comments.'
  );

  const slugOrId = decodeSegment(rawSlugOrId).trim();
  const commentId = decodeSegment(rawCommentId).trim();
  const recipe = slugOrId ? await repo.getRecipeBySlugOrId(slugOrId) : null;
  if (!recipe) {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
  }

  const existing = commentId ? await repo.getCommentById(recipe.id, commentId) : null;
  if (!existing) {
    throw new KinloomHttpError(404, 'COMMENT_NOT_FOUND', `Recipe comment '${commentId}' was not found.`);
  }
  assertCanEditRecipeComment(ctx, actor, existing);

  const parsed = UpdateRecipeCommentSchema.parse(await readJsonBody(ctx.request));
  const outcome = await repo.updateComment({
    recipe_id: recipe.id,
    comment_id: existing.id,
    body_md: parsed.body_md,
    edited_at: ctx.ports.clock.nowIso(),
  });
  if (outcome.kind === 'not_found') {
    throw new KinloomHttpError(404, 'COMMENT_NOT_FOUND', `Recipe comment '${commentId}' was not found.`);
  }

  return jsonResponse({
    comment: toPublicRecipeComment(outcome.comment, ctx.principal),
  });
}

// DELETE /api/plugins/recipes/:slugOrId/comments/:commentId (soft-delete by author or admin)
export async function handleDeleteRecipeComment(
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository,
  rawSlugOrId: string | undefined,
  rawCommentId: string | undefined
): Promise<Response> {
  const actor = requireSignedInRecipeUser(
    ctx,
    'Only signed-in family archive members may delete recipe comments.'
  );

  const slugOrId = decodeSegment(rawSlugOrId).trim();
  const commentId = decodeSegment(rawCommentId).trim();
  const recipe = slugOrId ? await repo.getRecipeBySlugOrId(slugOrId) : null;
  if (!recipe) {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
  }

  const existing = commentId ? await repo.getCommentById(recipe.id, commentId) : null;
  if (!existing) {
    throw new KinloomHttpError(404, 'COMMENT_NOT_FOUND', `Recipe comment '${commentId}' was not found.`);
  }
  const deletedByRole = resolveCommentDeleteRole(ctx, actor, existing);

  const outcome = await repo.softDeleteComment({
    recipe_id: recipe.id,
    comment_id: existing.id,
    deleted_at: ctx.ports.clock.nowIso(),
    deleted_by_role: deletedByRole,
  });
  if (outcome.kind === 'not_found') {
    throw new KinloomHttpError(404, 'COMMENT_NOT_FOUND', `Recipe comment '${commentId}' was not found.`);
  }

  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
}
