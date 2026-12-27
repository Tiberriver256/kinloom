import type { KinloomServerPluginContext, KinloomServerPluginRoute } from '@kinloom/core';
import { randomBytes, readStreamToBytes, toHex } from '../../crypto.js';
import { KinloomHttpError } from '../../errors.js';
import { decodeSegment, jsonResponse, readJsonBody } from '../../http/httpPrimitives.js';
import { hasSecurityEventEmitter, sanitizeMediaContentType } from '../../http/pluginLifecycle.js';
import { mapWithConcurrency } from '../../lib/concurrency.js';
import { compileLivingNamePatternFromStore } from '../../services/livingPrivacy.js';
import type { MediaUploadRejectionInfo } from '../../services/mediaService.js';
import {
  buildCookbookDocument,
  type CookbookExportFilters,
  type CookbookExportPhotoAsset,
  type CookbookExportRecipe,
  type CookbookExportRequest,
  CookbookExportRequestSchema,
  emitCookbookEpubBytes,
  isPhotoEligibleForCookbook,
  MAX_COOKBOOK_RECIPES,
  redactRecipeForCookbookExport,
  renderCookbookPdfBytes,
  serializeCookbookJson,
} from './cookbookExporter.js';
import {
  assertCanDeleteRecipe,
  assertCanEditRecipeComment,
  canCommentOnRecipe,
  canCreateOrEditRecipe,
  canStarRecipe,
  computeRecipePermissions,
  requireAuthenticatedMutationPrincipal,
  requirePhotoUploadActor,
  requireRecipeCommentActor,
  requireRecipeStarActorKey,
  requireRecipeWriteActor,
  requireSignedInRecipeMember,
  requireSignedInRecipeUser,
  resolveCommentDeleteRole,
} from './permissions.js';
import {
  buildPhotoUrl,
  type PublicRecipeAncestorRef,
  type PublicRecipeDetail,
  parseOptionalIntParam,
  parseOptionalMultipartBoolean,
  parseOptionalMultipartSortOrder,
  RECIPES_API_PREFIX,
  ReorderPhotosBodySchema,
  resolveDeceasedAncestorRefs,
  toPublicRecipeDetail,
  toPublicRecipePhoto,
  toPublicRecipeSummary,
} from './presenters.js';
import { clampRecipeListPagination, type RecipesRepository } from './recipesRepository.js';
import { type RecipesRuntimeContext, wrapRecipesRouteHandler } from './runtimeContext.js';
import {
  assertDeceasedRecipeAttribution,
  CreateRecipeCommentSchema,
  CreateRecipeInputSchema,
  deriveRecipeActorKey,
  type RecipeCardSide,
  RecipeCardSideSchema,
  type RecipeCommentRecord,
  type RecipeCourse,
  RecipeCourseSchema,
  type RecipePhotoRecord,
  type RecipeRecord,
  type RecipeSortMode,
  RecipeSortModeSchema,
  redactLivingRecipeAttribution,
  toPublicRecipeComment,
  UpdateRecipeCommentSchema,
  UpdateRecipeInputSchema,
  UpdateRecipePhotoInputSchema,
} from './schemas.js';

const COOKBOOK_PHOTO_CONCURRENCY = 6;

export function splitRecipesRouteSegments(pathname: string): readonly string[] {
  const clean = pathname.replace(/\/+$/, '') || '/';
  const rest = clean === RECIPES_API_PREFIX ? '' : clean.slice(RECIPES_API_PREFIX.length + 1);
  return rest ? rest.split('/').filter(Boolean) : [];
}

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

function parseBooleanQueryParam(raw: string | null, defaultValue: boolean): boolean {
  if (raw === null || raw.trim() === '') {
    return defaultValue;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true' || normalized === 'yes') {
    return true;
  }
  if (normalized === '0' || normalized === 'false' || normalized === 'no') {
    return false;
  }
  return defaultValue;
}

function parseCookbookExportFromQuery(sp: URLSearchParams): CookbookExportRequest {
  const filters: CookbookExportFilters = {};
  const q = sp.get('q')?.trim();
  const course = (sp.get('course') ?? sp.get('category'))?.trim();
  const era = sp.get('era')?.trim();
  const tag = sp.get('tag')?.trim().toLowerCase();
  const attributedPersonId = sp.get('attributed_person_id')?.trim();

  if (q) {
    filters.q = q;
  }
  if (course) {
    const parsedCourse = RecipeCourseSchema.safeParse(course);
    if (!parsedCourse.success) {
      throw new KinloomHttpError(400, 'VALIDATION_ERROR', `Invalid recipe course '${course}'.`);
    }
    filters.course = parsedCourse.data;
  }
  if (era) {
    filters.era = era;
  }
  if (tag) {
    filters.tag = tag;
  }
  if (attributedPersonId) {
    filters.attributed_person_id = attributedPersonId;
  }

  const rawRequest: Record<string, unknown> = {
    scope: sp.get('scope')?.trim() || 'all',
    format: sp.get('format')?.trim().toLowerCase() || 'pdf',
    group_by: sp.get('group_by')?.trim().toLowerCase() || 'course',
    include_photos: parseBooleanQueryParam(sp.get('include_photos'), true),
    include_stories: parseBooleanQueryParam(sp.get('include_stories'), true),
  };
  const title = sp.get('title')?.trim();
  if (title) {
    rawRequest['title'] = title;
  }
  const dedication = sp.get('dedication')?.trim();
  if (dedication) {
    rawRequest['dedication'] = dedication;
  }
  if (Object.keys(filters).length > 0) {
    rawRequest['filters'] = filters;
  }

  const parsed = CookbookExportRequestSchema.safeParse(rawRequest);
  if (!parsed.success) {
    throw new KinloomHttpError(
      400,
      'VALIDATION_ERROR',
      parsed.error.issues[0]?.message ?? 'Invalid cookbook export parameters.'
    );
  }
  return parsed.data;
}

function trimDashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) === 45) {
    start += 1;
  }
  while (end > start && value.charCodeAt(end - 1) === 45) {
    end -= 1;
  }
  return value.slice(start, end);
}

function buildCookbookDownloadFilename(title: string, ext: 'pdf' | 'epub' | 'json'): string {
  const slug = trimDashes(trimDashes(title.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-')).slice(0, 64));
  return `${slug || 'family-cookbook'}.${ext}`;
}

export function createRecipesHttpRoutes(runtime: RecipesRuntimeContext): readonly KinloomServerPluginRoute[] {
  function assertCookbookExportReadAccess(ctx: KinloomServerPluginContext): void {
    const requiresAuth =
      runtime.readMinRole === 'viewer' || (runtime.readMinRole === 'archive_read' && ctx.mode === 'private');
    if (requiresAuth && ctx.principal.kind === 'anonymous') {
      throw new KinloomHttpError(
        401,
        'UNAUTHORIZED',
        'Sign in to export a cookbook from this family archive.'
      );
    }
  }

  async function handleCookbookExportRequest(
    ctx: KinloomServerPluginContext,
    repo: RecipesRepository,
    requestInput: CookbookExportRequest
  ): Promise<Response> {
    assertCookbookExportReadAccess(ctx);

    const [livingIds, viewerActorKey] = await Promise.all([
      ctx.ports.repository.getLivingPersonIds(),
      deriveRecipeActorKey(ctx.principal),
    ]);

    const refYear = ctx.siteConfig.privacy.referenceYear ?? ctx.ports.clock.currentYear();
    const livingPattern =
      livingIds.size > 0
        ? await compileLivingNamePatternFromStore(ctx.ports.repository, ctx.siteConfig, refYear, livingIds)
        : null;

    const collected: RecipeRecord[] = [];
    let truncated = false;
    const favoritesMode = requestInput.scope === 'favorites';

    if (!favoritesMode || viewerActorKey !== null) {
      const filters = requestInput.scope === 'filtered' ? requestInput.filters : undefined;
      const pageSize = 100;
      let offset = 0;

      while (collected.length < MAX_COOKBOOK_RECIPES + 1) {
        const remaining = MAX_COOKBOOK_RECIPES + 1 - collected.length;
        const limit = Math.min(pageSize, remaining);
        const page = await repo.listRecipes({
          q: filters?.q,
          course: filters?.course,
          era: filters?.era,
          tag: filters?.tag,
          attributed_person_id: filters?.attributed_person_id,
          favorites_for_actor_key: favoritesMode ? (viewerActorKey ?? undefined) : undefined,
          viewer_actor_key: viewerActorKey ?? undefined,
          sort: 'alpha',
          limit,
          offset,
          exclude_living_person_ids: livingIds,
          include_facets: false,
        });
        for (const item of page.items) {
          collected.push(item.recipe);
        }
        offset += page.items.length;
        if (page.items.length < limit || offset >= page.total) {
          break;
        }
      }

      if (collected.length > MAX_COOKBOOK_RECIPES) {
        truncated = true;
        collected.length = MAX_COOKBOOK_RECIPES;
      }
    }

    const ancestorIds: string[] = [];
    for (const recipe of collected) {
      if (recipe.attributed_person_id !== null && !livingIds.has(recipe.attributed_person_id)) {
        ancestorIds.push(recipe.attributed_person_id);
      }
    }
    const ancestorRefs = await resolveDeceasedAncestorRefs(ancestorIds, ctx.ports.repository, livingIds);

    const collectedIds = collected.map((r) => r.id);
    const willEmbedPhotoBytes =
      requestInput.include_photos && (requestInput.format === 'epub' || requestInput.format === 'pdf');
    const willIncludePhotoMetadata =
      requestInput.include_photos && (willEmbedPhotoBytes || requestInput.format === 'json');

    const [commentsByRecipeId, photosByRecipeId] = await Promise.all([
      requestInput.include_stories && collectedIds.length > 0
        ? repo.listCommentsForRecipes(collectedIds)
        : Promise.resolve(new Map<string, readonly RecipeCommentRecord[]>()),
      willIncludePhotoMetadata && collectedIds.length > 0
        ? repo.listPhotosForRecipes(collectedIds)
        : Promise.resolve(new Map<string, readonly RecipePhotoRecord[]>()),
    ]);

    let totalPhotoBytes = 0;
    let embeddedPhotosCount = 0;
    let skippedPhotosCount = 0;
    const embeddedPhotosByRecipeIndex: Array<CookbookExportPhotoAsset | undefined> = willEmbedPhotoBytes
      ? new Array(collected.length)
      : [];

    if (willEmbedPhotoBytes) {
      let cursor = 0;
      while (cursor < collected.length) {
        const batchStartTotalPhotoBytes = totalPhotoBytes;
        let projectedPhotoBytes = totalPhotoBytes;
        const batch: Array<{ readonly index: number; readonly recipe: RecipeRecord }> = [];

        while (cursor < collected.length) {
          const recipe = collected[cursor];
          if (!recipe) {
            cursor += 1;
            continue;
          }
          const photoRecords = photosByRecipeId.get(recipe.id) ?? [];
          const firstEligible = photoRecords.find((photo) =>
            isPhotoEligibleForCookbook(photo, batchStartTotalPhotoBytes)
          );
          if (!firstEligible) {
            skippedPhotosCount += photoRecords.length;
            cursor += 1;
            continue;
          }
          if (!isPhotoEligibleForCookbook(firstEligible, projectedPhotoBytes)) {
            // Stop growing this batch once the projected budget is full; if an earlier
            // recipe in the batch misses in R2, the next iteration will reconsider `cursor`.
            break;
          }
          batch.push({ index: cursor, recipe });
          projectedPhotoBytes += firstEligible.size_bytes;
          cursor += 1;
        }

        if (batch.length === 0) {
          break;
        }

        const fetchedBatch = await mapWithConcurrency(
          batch,
          COOKBOOK_PHOTO_CONCURRENCY,
          async ({ recipe }) => {
            const photoRecords = photosByRecipeId.get(recipe.id) ?? [];
            let localSkipped = 0;
            for (const photo of photoRecords) {
              if (!isPhotoEligibleForCookbook(photo, batchStartTotalPhotoBytes)) {
                localSkipped += 1;
                continue;
              }
              const mediaObj = await ctx.ports.mediaStore.get(photo.r2_key);
              if (!mediaObj) {
                localSkipped += 1;
                continue;
              }
              const bytes = await readStreamToBytes(mediaObj.body);
              if (
                !isPhotoEligibleForCookbook(
                  { ...photo, size_bytes: bytes.byteLength },
                  batchStartTotalPhotoBytes
                )
              ) {
                localSkipped += 1;
                continue;
              }
              const mimeType = photo.mime_type === 'image/png' ? 'image/png' : 'image/jpeg';
              const ext = mimeType === 'image/png' ? 'png' : 'jpg';
              const asset: CookbookExportPhotoAsset = {
                id: photo.id,
                filename: `${photo.id}.${ext}`,
                mimeType,
                bytes,
                width: photo.width,
                height: photo.height,
                caption: photo.caption,
              };
              // EPUB and PDF cookbook emitters only embed the primary (first eligible) photo per recipe.
              return { asset, photo, skippedCount: localSkipped };
            }
            return { asset: null, photo: null, skippedCount: localSkipped };
          }
        );

        for (let i = 0; i < batch.length; i += 1) {
          const entry = batch[i];
          const result = fetchedBatch[i];
          if (!entry || !result) {
            continue;
          }
          skippedPhotosCount += result.skippedCount;
          if (!result.asset || !result.photo) {
            continue;
          }
          if (
            !isPhotoEligibleForCookbook(
              { ...result.photo, size_bytes: result.asset.bytes.byteLength },
              totalPhotoBytes
            )
          ) {
            skippedPhotosCount += 1;
            continue;
          }
          totalPhotoBytes += result.asset.bytes.byteLength;
          embeddedPhotosCount += 1;
          embeddedPhotosByRecipeIndex[entry.index] = result.asset;
        }
      }
    }

    const redactedRecipes: CookbookExportRecipe[] = [];

    for (const [index, recipe] of collected.entries()) {
      const comments = requestInput.include_stories ? (commentsByRecipeId.get(recipe.id) ?? []) : [];
      const photos: CookbookExportPhotoAsset[] = [];

      if (willEmbedPhotoBytes) {
        const embeddedPhoto = embeddedPhotosByRecipeIndex[index];
        if (embeddedPhoto) {
          photos.push(embeddedPhoto);
        }
      } else if (willIncludePhotoMetadata) {
        const photoRecords = photosByRecipeId.get(recipe.id) ?? [];
        for (const photo of photoRecords) {
          if (!isPhotoEligibleForCookbook(photo, totalPhotoBytes)) {
            skippedPhotosCount += 1;
            continue;
          }
          const mimeType = photo.mime_type === 'image/png' ? 'image/png' : 'image/jpeg';
          const ext = mimeType === 'image/png' ? 'png' : 'jpg';
          photos.push({
            id: photo.id,
            filename: `${photo.id}.${ext}`,
            mimeType,
            bytes: new Uint8Array(0),
            width: photo.width,
            height: photo.height,
            caption: photo.caption,
          });
        }
      }

      const ancestorRef =
        recipe.attributed_person_id !== null ? (ancestorRefs.get(recipe.attributed_person_id) ?? null) : null;

      redactedRecipes.push(
        redactRecipeForCookbookExport({
          recipe,
          livingIds,
          livingPattern,
          ancestorRef,
          includeStories: requestInput.include_stories,
          photos,
          comments,
        })
      );
    }

    const familyName =
      ctx.siteConfig.site.familyName?.trim() || ctx.siteConfig.site.title?.trim() || 'Family Archive';
    const title = requestInput.title?.trim() || `${familyName} Cookbook`;

    const doc = buildCookbookDocument({
      title,
      dedication: requestInput.dedication,
      familyName,
      groupBy: requestInput.group_by,
      includePhotos: requestInput.include_photos,
      includeStories: requestInput.include_stories,
      generatedAt: ctx.ports.clock.nowIso(),
      livingPattern,
      recipes: redactedRecipes,
      truncated,
      skippedPhotosCount,
    });

    const baseHeaders: Record<string, string> = {
      'cache-control': 'no-store',
      'x-kinloom-cookbook-recipe-count': String(doc.totalRecipes),
      'x-kinloom-cookbook-truncated': doc.truncated ? 'true' : 'false',
    };

    if (requestInput.format === 'json') {
      const payload = serializeCookbookJson(doc);
      const filename = buildCookbookDownloadFilename(doc.title, 'json');
      return new Response(JSON.stringify(payload, null, 2), {
        status: 200,
        headers: {
          ...baseHeaders,
          'x-kinloom-cookbook-engine': 'json',
          'x-kinloom-cookbook-embedded-photos': '0',
          'x-kinloom-cookbook-skipped-photos': String(doc.skippedPhotosCount),
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': `attachment; filename="${filename}"`,
        },
      });
    }

    if (requestInput.format === 'epub') {
      const bytes = emitCookbookEpubBytes(doc);
      const filename = buildCookbookDownloadFilename(doc.title, 'epub');
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          ...baseHeaders,
          'x-kinloom-cookbook-engine': 'epub',
          'x-kinloom-cookbook-embedded-photos': String(embeddedPhotosCount),
          'x-kinloom-cookbook-skipped-photos': String(doc.skippedPhotosCount),
          'content-type': 'application/epub+zip',
          'content-disposition': `attachment; filename="${filename}"`,
        },
      });
    }

    const pdfResult = await renderCookbookPdfBytes(
      doc,
      runtime.compileTypstPdf ? { compileTypstPdf: runtime.compileTypstPdf } : undefined
    );
    const filename = buildCookbookDownloadFilename(doc.title, 'pdf');
    return new Response(new Uint8Array(pdfResult.bytes), {
      status: 200,
      headers: {
        ...baseHeaders,
        'x-kinloom-cookbook-engine': pdfResult.engine,
        'x-kinloom-cookbook-embedded-photos': String(pdfResult.embeddedPhotosCount),
        'x-kinloom-cookbook-skipped-photos': String(pdfResult.skippedPhotosCount),
        'content-type': 'application/pdf',
        'content-disposition': `attachment; filename="${filename}"`,
      },
    });
  }
  async function handleGetRequest(ctx: KinloomServerPluginContext): Promise<Response> {
    const repo = runtime.resolveRepository(ctx);
    const segments = splitRecipesRouteSegments(ctx.url.pathname);

    // 1. GET /api/plugins/recipes (catalog browse/search/filter/pagination)
    if (segments.length === 0) {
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

    // 1b. GET /api/plugins/recipes/export/cookbook (batch standalone cookbook export)
    if (segments.length === 2 && segments[0] === 'export' && segments[1] === 'cookbook') {
      const parsed = parseCookbookExportFromQuery(ctx.url.searchParams);
      return handleCookbookExportRequest(ctx, repo, parsed);
    }

    // 2. GET /api/plugins/recipes/photos/:photoId
    if (segments.length === 2 && segments[0] === 'photos') {
      const photoId = decodeSegment(segments[1]).trim();
      if (!photoId) {
        throw new KinloomHttpError(404, 'PHOTO_NOT_FOUND', 'Recipe photo not found.');
      }
      const photo = await repo.getPhotoById(photoId);
      if (!photo) {
        throw new KinloomHttpError(404, 'PHOTO_NOT_FOUND', `Recipe photo '${photoId}' was not found.`);
      }
      return runtime.servePhotoByRecord(ctx, photo);
    }

    // 3. GET /api/plugins/recipes/:slugOrId/photos/:photoId
    if (segments.length === 3 && segments[1] === 'photos') {
      const slugOrId = decodeSegment(segments[0]).trim();
      const photoId = decodeSegment(segments[2]).trim();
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

    // 4. GET /api/plugins/recipes/by-person/:personId
    if (segments.length === 2 && segments[0] === 'by-person') {
      const personId = decodeSegment(segments[1]).trim();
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

    // 4b. GET /api/plugins/recipes/:slugOrId/comments
    if (segments.length === 2 && segments[1] === 'comments') {
      const slugOrId = decodeSegment(segments[0]).trim();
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

    // 5. GET /api/plugins/recipes/:slugOrId
    if (segments.length === 1) {
      const slugOrId = decodeSegment(segments[0]).trim();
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
          ? await resolveDeceasedAncestorRefs(
              [safeRecipe.attributed_person_id],
              ctx.ports.repository,
              livingIds
            )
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

    throw new KinloomHttpError(404, 'NOT_FOUND', `Route GET ${ctx.url.pathname} was not found.`);
  }

  async function handleUpdateRecipe(
    ctx: KinloomServerPluginContext,
    repo: RecipesRepository,
    slugOrId: string
  ): Promise<Response> {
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

  async function handlePostRequest(ctx: KinloomServerPluginContext): Promise<Response> {
    const repo = runtime.resolveRepository(ctx);
    const segments = splitRecipesRouteSegments(ctx.url.pathname);

    // POST /api/plugins/recipes/export/cookbook (batch standalone cookbook export; read-access scoped)
    if (segments.length === 2 && segments[0] === 'export' && segments[1] === 'cookbook') {
      assertCookbookExportReadAccess(ctx);
      const body = await readJsonBody(ctx.request);
      const parsed = CookbookExportRequestSchema.safeParse(body);
      if (!parsed.success) {
        throw new KinloomHttpError(
          400,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message ?? 'Invalid cookbook export request.'
        );
      }
      return handleCookbookExportRequest(ctx, repo, parsed.data);
    }

    requireAuthenticatedMutationPrincipal(ctx);

    // POST /api/plugins/recipes/:slugOrId/comments (create top-level comment or depth-1 reply)
    if (segments.length === 2 && segments[1] === 'comments') {
      const settings = await runtime.resolveRuntimeSettings(ctx.ports);
      const actor = await requireRecipeCommentActor(ctx, settings);

      const slugOrId = decodeSegment(segments[0]).trim();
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

    // POST /api/plugins/recipes/:slugOrId/star (idempotent star)
    if (segments.length === 2 && segments[1] === 'star') {
      const settings = await runtime.resolveRuntimeSettings(ctx.ports);
      const actorKey = await requireRecipeStarActorKey(ctx, settings);

      const slugOrId = decodeSegment(segments[0]).trim();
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

    // POST /api/plugins/recipes (create structured recipe)
    if (segments.length === 0) {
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

    // POST /api/plugins/recipes/:slugOrId/photos
    if (segments.length === 2 && segments[1] === 'photos') {
      const settings = await runtime.resolveRuntimeSettings(ctx.ports);
      const actor = requirePhotoUploadActor(ctx, settings);

      const slugOrId = decodeSegment(segments[0]).trim();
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
    if (segments.length === 3 && segments[1] === 'photos' && segments[2] === 'reorder') {
      const settings = await runtime.resolveRuntimeSettings(ctx.ports);
      requirePhotoUploadActor(ctx, settings);

      const slugOrId = decodeSegment(segments[0]).trim();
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

    throw new KinloomHttpError(404, 'NOT_FOUND', `Route POST ${ctx.url.pathname} was not found.`);
  }

  async function handlePutRequest(ctx: KinloomServerPluginContext): Promise<Response> {
    const repo = runtime.resolveRepository(ctx);
    const segments = splitRecipesRouteSegments(ctx.url.pathname);

    // PUT /api/plugins/recipes/:slugOrId
    if (segments.length === 1) {
      const slugOrId = decodeSegment(segments[0]).trim();
      return handleUpdateRecipe(ctx, repo, slugOrId);
    }

    throw new KinloomHttpError(404, 'NOT_FOUND', `Route PUT ${ctx.url.pathname} was not found.`);
  }

  async function handlePatchRequest(ctx: KinloomServerPluginContext): Promise<Response> {
    requireAuthenticatedMutationPrincipal(ctx);
    const repo = runtime.resolveRepository(ctx);
    const segments = splitRecipesRouteSegments(ctx.url.pathname);

    // PATCH /api/plugins/recipes/:slugOrId
    if (segments.length === 1) {
      const slugOrId = decodeSegment(segments[0]).trim();
      return handleUpdateRecipe(ctx, repo, slugOrId);
    }

    // PATCH /api/plugins/recipes/:slugOrId/comments/:commentId (owner-only edit)
    if (segments.length === 3 && segments[1] === 'comments') {
      const actor = requireSignedInRecipeUser(
        ctx,
        'Only signed-in family archive members may edit recipe comments.'
      );

      const slugOrId = decodeSegment(segments[0]).trim();
      const commentId = decodeSegment(segments[2]).trim();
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

    // PATCH /api/plugins/recipes/:slugOrId/photos/:photoId
    if (segments.length === 3 && segments[1] === 'photos') {
      const settings = await runtime.resolveRuntimeSettings(ctx.ports);
      requirePhotoUploadActor(ctx, settings);

      const slugOrId = decodeSegment(segments[0]).trim();
      const photoId = decodeSegment(segments[2]).trim();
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

    throw new KinloomHttpError(404, 'NOT_FOUND', `Route PATCH ${ctx.url.pathname} was not found.`);
  }

  async function handleDeleteRequest(ctx: KinloomServerPluginContext): Promise<Response> {
    requireAuthenticatedMutationPrincipal(ctx);
    const repo = runtime.resolveRepository(ctx);
    const segments = splitRecipesRouteSegments(ctx.url.pathname);

    // DELETE /api/plugins/recipes/:slugOrId/star (idempotent unstar)
    if (segments.length === 2 && segments[1] === 'star') {
      const settings = await runtime.resolveRuntimeSettings(ctx.ports);
      const actorKey = await requireRecipeStarActorKey(ctx, settings);

      const slugOrId = decodeSegment(segments[0]).trim();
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

    // DELETE /api/plugins/recipes/:slugOrId (soft-delete by owner or admin)
    if (segments.length === 1) {
      const actor = requireSignedInRecipeMember(
        ctx,
        'Only signed-in family archive members may delete recipes.'
      );
      const slugOrId = decodeSegment(segments[0]).trim();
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

    // DELETE /api/plugins/recipes/:slugOrId/comments/:commentId (soft-delete by author or admin)
    if (segments.length === 3 && segments[1] === 'comments') {
      const actor = requireSignedInRecipeUser(
        ctx,
        'Only signed-in family archive members may delete recipe comments.'
      );

      const slugOrId = decodeSegment(segments[0]).trim();
      const commentId = decodeSegment(segments[2]).trim();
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

    // DELETE /api/plugins/recipes/:slugOrId/photos/:photoId
    if (segments.length === 3 && segments[1] === 'photos') {
      const settings = await runtime.resolveRuntimeSettings(ctx.ports);
      requirePhotoUploadActor(ctx, settings);

      const slugOrId = decodeSegment(segments[0]).trim();
      const photoId = decodeSegment(segments[2]).trim();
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
