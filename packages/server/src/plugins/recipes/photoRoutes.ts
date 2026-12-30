import type { KinloomServerPluginContext } from '@kinloom/core';
import { randomBytes, toHex } from '../../crypto.js';
import { KinloomHttpError } from '../../errors.js';
import { decodeSegment, jsonResponse, readJsonBody } from '../../http/httpPrimitives.js';
import { hasSecurityEventEmitter, sanitizeMediaContentType } from '../../http/pluginLifecycle.js';
import type { MediaUploadRejectionInfo } from '../../services/mediaService.js';
import { requirePhotoUploadActor } from './permissions.js';
import {
  buildPhotoUrl,
  parseOptionalMultipartBoolean,
  parseOptionalMultipartSortOrder,
  ReorderPhotosBodySchema,
  toPublicRecipePhoto,
} from './presenters.js';
import type { RecipesRepository } from './recipesRepository.js';
import type { RecipesRuntimeContext } from './runtimeContext.js';
import { type RecipeCardSide, RecipeCardSideSchema, UpdateRecipePhotoInputSchema } from './schemas.js';

// GET /api/plugins/recipes/photos/:photoId
export async function handleGetPhotoById(
  runtime: RecipesRuntimeContext,
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository,
  rawPhotoId: string | undefined
): Promise<Response> {
  const photoId = decodeSegment(rawPhotoId).trim();
  if (!photoId) {
    throw new KinloomHttpError(404, 'PHOTO_NOT_FOUND', 'Recipe photo not found.');
  }
  const photo = await repo.getPhotoById(photoId);
  if (!photo) {
    throw new KinloomHttpError(404, 'PHOTO_NOT_FOUND', `Recipe photo '${photoId}' was not found.`);
  }
  return runtime.servePhotoByRecord(ctx, photo);
}

// GET /api/plugins/recipes/:slugOrId/photos/:photoId
export async function handleGetRecipePhoto(
  runtime: RecipesRuntimeContext,
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository,
  rawSlugOrId: string | undefined,
  rawPhotoId: string | undefined
): Promise<Response> {
  const slugOrId = decodeSegment(rawSlugOrId).trim();
  const photoId = decodeSegment(rawPhotoId).trim();
  if (!slugOrId || !photoId) {
    throw new KinloomHttpError(404, 'PHOTO_NOT_FOUND', 'Recipe photo not found.');
  }
  const recipe = await repo.getRecipeBySlugOrId(slugOrId);
  if (!recipe) {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
  }
  const photo = await repo.getPhotoById(photoId);
  if (!photo || photo.recipe_id !== recipe.id) {
    throw new KinloomHttpError(404, 'PHOTO_NOT_FOUND', `Recipe photo '${photoId}' was not found.`);
  }
  return runtime.servePhotoByRecord(ctx, photo);
}

// POST /api/plugins/recipes/:slugOrId/photos
export async function handleUploadRecipePhoto(
  runtime: RecipesRuntimeContext,
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository,
  rawSlugOrId: string | undefined
): Promise<Response> {
  const settings = await runtime.resolveRuntimeSettings(ctx.ports);
  const actor = requirePhotoUploadActor(ctx, settings);

  const slugOrId = decodeSegment(rawSlugOrId).trim();
  const recipe = slugOrId ? await repo.getRecipeBySlugOrId(slugOrId) : null;
  if (!recipe) {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
  }

  const existingPhotos = await repo.listPhotosForRecipe(recipe.id);
  if (existingPhotos.length >= settings.max_photos_per_recipe) {
    throw new KinloomHttpError(
      400,
      'MAX_PHOTOS_EXCEEDED',
      `This recipe already has the maximum of ${settings.max_photos_per_recipe} photos.`
    );
  }

  let formData: FormData;
  try {
    formData = await ctx.request.formData();
  } catch {
    throw new KinloomHttpError(400, 'VALIDATION_ERROR', 'Expected multipart/form-data upload payload.');
  }

  const filePart = formData.get('file');
  if (!filePart || typeof filePart === 'string') {
    throw new KinloomHttpError(400, 'VALIDATION_ERROR', 'Missing file field in multipart upload.');
  }

  const rawCaption = formData.get('caption');
  if (rawCaption !== null && typeof rawCaption !== 'string') {
    throw new KinloomHttpError(400, 'VALIDATION_ERROR', "Field 'caption' must be text.");
  }
  const caption = (rawCaption ?? '').trim();
  if (caption.length > 240) {
    throw new KinloomHttpError(400, 'VALIDATION_ERROR', 'Photo caption must be 240 characters or fewer.');
  }

  const rawCardSide = formData.get('card_side');
  if (rawCardSide !== null && typeof rawCardSide !== 'string') {
    throw new KinloomHttpError(400, 'VALIDATION_ERROR', "Field 'card_side' must be text.");
  }
  let cardSide: RecipeCardSide = 'front';
  if (rawCardSide !== null && rawCardSide.trim().length > 0) {
    const parsedSide = RecipeCardSideSchema.safeParse(rawCardSide.trim());
    if (!parsedSide.success) {
      throw new KinloomHttpError(400, 'VALIDATION_ERROR', `Invalid card_side '${rawCardSide}'.`);
    }
    cardSide = parsedSide.data;
  }

  const setCover = parseOptionalMultipartBoolean(formData.get('set_cover'), 'set_cover');
  const sortOrder = parseOptionalMultipartSortOrder(formData.get('sort_order'));

  const rawBytes = new Uint8Array(await filePart.arrayBuffer());
  const photoId = `pho_${toHex(randomBytes(8))}`;
  const mediaService = runtime.createMediaService(ctx);
  const onUploadRejected = hasSecurityEventEmitter(ctx)
    ? (info: MediaUploadRejectionInfo) => {
        ctx.emitSecurityEvent({
          type: 'media.upload.rejected',
          status: info.status,
          reason: info.reason,
          contentType: sanitizeMediaContentType(info.contentType),
          sizeBytes: info.sizeBytes,
          ...(info.maxBytes !== undefined ? { maxBytes: info.maxBytes } : {}),
        });
      }
    : undefined;

  const stored = await mediaService.storeImage({
    bytes: rawBytes,
    contentType: filePart.type,
    resourceId: recipe.id,
    assetId: photoId,
    maxBytesOverride: settings.max_photo_mb * 1024 * 1024,
    onUploadRejected,
  });

  const added = await repo.addPhoto({
    id: photoId,
    recipe_id: recipe.id,
    r2_key: stored.key,
    mime_type: stored.mimeType,
    size_bytes: stored.sizeBytes,
    sha256: stored.sha256,
    width: stored.width,
    height: stored.height,
    orientation: stored.orientation,
    caption,
    card_side: cardSide,
    sort_order: sortOrder,
    set_cover: setCover,
    uploaded_by: actor,
    nowIso: ctx.ports.clock.nowIso(),
  });

  if (!added) {
    await mediaService.deleteObject(stored.key);
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
  }

  return jsonResponse(
    {
      photo: toPublicRecipePhoto(added.photo),
      cover_photo_id: added.cover_photo_id,
      cover_photo_url: added.cover_photo_id ? buildPhotoUrl(added.cover_photo_id) : null,
    },
    201
  );
}

// POST /api/plugins/recipes/:slugOrId/photos/reorder
export async function handleReorderRecipePhotos(
  runtime: RecipesRuntimeContext,
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository,
  rawSlugOrId: string | undefined
): Promise<Response> {
  const settings = await runtime.resolveRuntimeSettings(ctx.ports);
  requirePhotoUploadActor(ctx, settings);

  const slugOrId = decodeSegment(rawSlugOrId).trim();
  const recipe = slugOrId ? await repo.getRecipeBySlugOrId(slugOrId) : null;
  if (!recipe) {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
  }

  const parsed = ReorderPhotosBodySchema.parse(await readJsonBody(ctx.request));
  const reordered = await repo.reorderPhotos(recipe.id, parsed.photo_ids, ctx.ports.clock.nowIso());
  if (!reordered) {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
  }

  return jsonResponse({
    photos: reordered.map(toPublicRecipePhoto),
  });
}

// PATCH /api/plugins/recipes/:slugOrId/photos/:photoId
export async function handleUpdateRecipePhoto(
  runtime: RecipesRuntimeContext,
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository,
  rawSlugOrId: string | undefined,
  rawPhotoId: string | undefined
): Promise<Response> {
  const settings = await runtime.resolveRuntimeSettings(ctx.ports);
  requirePhotoUploadActor(ctx, settings);

  const slugOrId = decodeSegment(rawSlugOrId).trim();
  const photoId = decodeSegment(rawPhotoId).trim();
  const recipe = slugOrId ? await repo.getRecipeBySlugOrId(slugOrId) : null;
  if (!recipe) {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
  }

  const patch = UpdateRecipePhotoInputSchema.parse(await readJsonBody(ctx.request));
  const updated = await repo.updatePhoto({
    recipe_id: recipe.id,
    photo_id: photoId,
    caption: patch.caption,
    card_side: patch.card_side,
    sort_order: patch.sort_order,
    set_cover: patch.set_cover,
    nowIso: ctx.ports.clock.nowIso(),
  });
  if (!updated) {
    throw new KinloomHttpError(404, 'PHOTO_NOT_FOUND', `Recipe photo '${photoId}' was not found.`);
  }

  return jsonResponse({
    photo: toPublicRecipePhoto(updated.photo),
    cover_photo_id: updated.cover_photo_id,
    cover_photo_url: updated.cover_photo_id ? buildPhotoUrl(updated.cover_photo_id) : null,
  });
}

// DELETE /api/plugins/recipes/:slugOrId/photos/:photoId
export async function handleDeleteRecipePhoto(
  runtime: RecipesRuntimeContext,
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository,
  rawSlugOrId: string | undefined,
  rawPhotoId: string | undefined
): Promise<Response> {
  const settings = await runtime.resolveRuntimeSettings(ctx.ports);
  requirePhotoUploadActor(ctx, settings);

  const slugOrId = decodeSegment(rawSlugOrId).trim();
  const photoId = decodeSegment(rawPhotoId).trim();
  const recipe = slugOrId ? await repo.getRecipeBySlugOrId(slugOrId) : null;
  if (!recipe) {
    throw new KinloomHttpError(404, 'RECIPE_NOT_FOUND', `Recipe '${slugOrId}' was not found.`);
  }

  const deleted = await repo.softDeletePhoto(recipe.id, photoId, ctx.ports.clock.nowIso());
  if (!deleted) {
    throw new KinloomHttpError(404, 'PHOTO_NOT_FOUND', `Recipe photo '${photoId}' was not found.`);
  }

  const mediaService = runtime.createMediaService(ctx);
  await mediaService.deleteObject(deleted.r2_key);

  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
}
