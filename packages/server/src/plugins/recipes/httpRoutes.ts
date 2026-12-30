import type { KinloomServerPluginContext, KinloomServerPluginRoute } from '@kinloom/core';
import { KinloomHttpError } from '../../errors.js';
import {
  handleCreateRecipeComment,
  handleDeleteRecipeComment,
  handleListRecipeComments,
  handleUpdateRecipeComment,
} from './commentRoutes.js';
import { handleGetCookbookExport, handlePostCookbookExport } from './cookbookExportRoutes.js';
import { requireAuthenticatedMutationPrincipal } from './permissions.js';
import {
  handleDeleteRecipePhoto,
  handleGetPhotoById,
  handleGetRecipePhoto,
  handleReorderRecipePhotos,
  handleUpdateRecipePhoto,
  handleUploadRecipePhoto,
} from './photoRoutes.js';
import { RECIPES_API_PREFIX } from './presenters.js';
import {
  handleCreateRecipe,
  handleDeleteRecipe,
  handleGetRecipeDetail,
  handleListRecipes,
  handleListRecipesByPerson,
  handleUpdateRecipe,
} from './recipeCrudRoutes.js';
import { type RecipesRuntimeContext, wrapRecipesRouteHandler } from './runtimeContext.js';
import { handleStarRecipe, handleUnstarRecipe } from './starRoutes.js';

export function splitRecipesRouteSegments(pathname: string): readonly string[] {
  const clean = pathname.replace(/\/+$/, '') || '/';
  const rest = clean === RECIPES_API_PREFIX ? '' : clean.slice(RECIPES_API_PREFIX.length + 1);
  return rest ? rest.split('/').filter(Boolean) : [];
}

export function createRecipesHttpRoutes(runtime: RecipesRuntimeContext): readonly KinloomServerPluginRoute[] {
  async function handleGetRequest(ctx: KinloomServerPluginContext): Promise<Response> {
    const repo = runtime.resolveRepository(ctx);
    const segments = splitRecipesRouteSegments(ctx.url.pathname);

    if (segments.length === 0) {
      return handleListRecipes(runtime, ctx, repo);
    }
    if (segments.length === 2 && segments[0] === 'export' && segments[1] === 'cookbook') {
      return handleGetCookbookExport(runtime, ctx, repo);
    }
    if (segments.length === 2 && segments[0] === 'photos') {
      return handleGetPhotoById(runtime, ctx, repo, segments[1]);
    }
    if (segments.length === 3 && segments[1] === 'photos') {
      return handleGetRecipePhoto(runtime, ctx, repo, segments[0], segments[2]);
    }
    if (segments.length === 2 && segments[0] === 'by-person') {
      return handleListRecipesByPerson(runtime, ctx, repo, segments[1]);
    }
    if (segments.length === 2 && segments[1] === 'comments') {
      return handleListRecipeComments(runtime, ctx, repo, segments[0]);
    }
    if (segments.length === 1) {
      return handleGetRecipeDetail(runtime, ctx, repo, segments[0]);
    }

    throw new KinloomHttpError(404, 'NOT_FOUND', `Route GET ${ctx.url.pathname} was not found.`);
  }

  async function handlePostRequest(ctx: KinloomServerPluginContext): Promise<Response> {
    const repo = runtime.resolveRepository(ctx);
    const segments = splitRecipesRouteSegments(ctx.url.pathname);

    if (segments.length === 2 && segments[0] === 'export' && segments[1] === 'cookbook') {
      return handlePostCookbookExport(runtime, ctx, repo);
    }

    requireAuthenticatedMutationPrincipal(ctx);

    if (segments.length === 2 && segments[1] === 'comments') {
      return handleCreateRecipeComment(runtime, ctx, repo, segments[0]);
    }
    if (segments.length === 2 && segments[1] === 'star') {
      return handleStarRecipe(runtime, ctx, repo, segments[0]);
    }
    if (segments.length === 0) {
      return handleCreateRecipe(runtime, ctx, repo);
    }
    if (segments.length === 2 && segments[1] === 'photos') {
      return handleUploadRecipePhoto(runtime, ctx, repo, segments[0]);
    }
    if (segments.length === 3 && segments[1] === 'photos' && segments[2] === 'reorder') {
      return handleReorderRecipePhotos(runtime, ctx, repo, segments[0]);
    }

    throw new KinloomHttpError(404, 'NOT_FOUND', `Route POST ${ctx.url.pathname} was not found.`);
  }

  async function handlePutRequest(ctx: KinloomServerPluginContext): Promise<Response> {
    const repo = runtime.resolveRepository(ctx);
    const segments = splitRecipesRouteSegments(ctx.url.pathname);

    if (segments.length === 1) {
      return handleUpdateRecipe(runtime, ctx, repo, segments[0]);
    }

    throw new KinloomHttpError(404, 'NOT_FOUND', `Route PUT ${ctx.url.pathname} was not found.`);
  }

  async function handlePatchRequest(ctx: KinloomServerPluginContext): Promise<Response> {
    requireAuthenticatedMutationPrincipal(ctx);
    const repo = runtime.resolveRepository(ctx);
    const segments = splitRecipesRouteSegments(ctx.url.pathname);

    if (segments.length === 1) {
      return handleUpdateRecipe(runtime, ctx, repo, segments[0]);
    }
    if (segments.length === 3 && segments[1] === 'comments') {
      return handleUpdateRecipeComment(ctx, repo, segments[0], segments[2]);
    }
    if (segments.length === 3 && segments[1] === 'photos') {
      return handleUpdateRecipePhoto(runtime, ctx, repo, segments[0], segments[2]);
    }

    throw new KinloomHttpError(404, 'NOT_FOUND', `Route PATCH ${ctx.url.pathname} was not found.`);
  }

  async function handleDeleteRequest(ctx: KinloomServerPluginContext): Promise<Response> {
    requireAuthenticatedMutationPrincipal(ctx);
    const repo = runtime.resolveRepository(ctx);
    const segments = splitRecipesRouteSegments(ctx.url.pathname);

    if (segments.length === 2 && segments[1] === 'star') {
      return handleUnstarRecipe(runtime, ctx, repo, segments[0]);
    }
    if (segments.length === 1) {
      return handleDeleteRecipe(ctx, repo, segments[0]);
    }
    if (segments.length === 3 && segments[1] === 'comments') {
      return handleDeleteRecipeComment(ctx, repo, segments[0], segments[2]);
    }
    if (segments.length === 3 && segments[1] === 'photos') {
      return handleDeleteRecipePhoto(runtime, ctx, repo, segments[0], segments[2]);
    }

    throw new KinloomHttpError(404, 'NOT_FOUND', `Route DELETE ${ctx.url.pathname} was not found.`);
  }

  return [
    {
      method: 'GET',
      pathPrefix: RECIPES_API_PREFIX,
      minRole: runtime.readMinRole,
      handle: wrapRecipesRouteHandler(handleGetRequest),
    },
    {
      method: 'POST',
      pathPrefix: RECIPES_API_PREFIX,
      minRole: 'public',
      handle: wrapRecipesRouteHandler(handlePostRequest),
    },
    {
      method: 'PUT',
      pathPrefix: RECIPES_API_PREFIX,
      minRole: 'editor',
      handle: wrapRecipesRouteHandler(handlePutRequest),
    },
    {
      method: 'PATCH',
      pathPrefix: RECIPES_API_PREFIX,
      minRole: 'public',
      handle: wrapRecipesRouteHandler(handlePatchRequest),
    },
    {
      method: 'DELETE',
      pathPrefix: RECIPES_API_PREFIX,
      minRole: 'public',
      handle: wrapRecipesRouteHandler(handleDeleteRequest),
    },
  ];
}
