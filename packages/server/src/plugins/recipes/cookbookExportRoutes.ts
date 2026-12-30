import type { KinloomServerPluginContext } from '@kinloom/core';
import { readStreamToBytes } from '../../crypto.js';
import { KinloomHttpError } from '../../errors.js';
import { readJsonBody } from '../../http/httpPrimitives.js';
import { mapWithConcurrency } from '../../lib/concurrency.js';
import { compileLivingNamePatternFromStore } from '../../services/livingPrivacy.js';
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
import { resolveDeceasedAncestorRefs } from './presenters.js';
import type { RecipesRepository } from './recipesRepository.js';
import type { RecipesRuntimeContext } from './runtimeContext.js';
import {
  deriveRecipeActorKey,
  type RecipeCommentRecord,
  RecipeCourseSchema,
  type RecipePhotoRecord,
  type RecipeRecord,
} from './schemas.js';

const COOKBOOK_PHOTO_CONCURRENCY = 6;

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

function assertCookbookExportReadAccess(
  runtime: RecipesRuntimeContext,
  ctx: KinloomServerPluginContext
): void {
  const requiresAuth =
    runtime.readMinRole === 'viewer' || (runtime.readMinRole === 'archive_read' && ctx.mode === 'private');
  if (requiresAuth && ctx.principal.kind === 'anonymous') {
    throw new KinloomHttpError(401, 'UNAUTHORIZED', 'Sign in to export a cookbook from this family archive.');
  }
}

/**
 * Exports a standalone family cookbook (PDF, EPUB, or JSON).
 * Living-person privacy state: queries raw recipe rows with `exclude_living_person_ids` and applies
 * fail-closed living-person redaction via `compileLivingNamePatternFromStore` and `redactRecipeForCookbookExport`.
 */
async function handleCookbookExportRequest(
  runtime: RecipesRuntimeContext,
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository,
  requestInput: CookbookExportRequest
): Promise<Response> {
  assertCookbookExportReadAccess(runtime, ctx);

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

      const fetchedBatch = await mapWithConcurrency(batch, COOKBOOK_PHOTO_CONCURRENCY, async ({ recipe }) => {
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
            !isPhotoEligibleForCookbook({ ...photo, size_bytes: bytes.byteLength }, batchStartTotalPhotoBytes)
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
      });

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

export async function handleGetCookbookExport(
  runtime: RecipesRuntimeContext,
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository
): Promise<Response> {
  const parsed = parseCookbookExportFromQuery(ctx.url.searchParams);
  return handleCookbookExportRequest(runtime, ctx, repo, parsed);
}

export async function handlePostCookbookExport(
  runtime: RecipesRuntimeContext,
  ctx: KinloomServerPluginContext,
  repo: RecipesRepository
): Promise<Response> {
  assertCookbookExportReadAccess(runtime, ctx);
  const body = await readJsonBody(ctx.request);
  const parsed = CookbookExportRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new KinloomHttpError(
      400,
      'VALIDATION_ERROR',
      parsed.error.issues[0]?.message ?? 'Invalid cookbook export request.'
    );
  }
  return handleCookbookExportRequest(runtime, ctx, repo, parsed.data);
}
