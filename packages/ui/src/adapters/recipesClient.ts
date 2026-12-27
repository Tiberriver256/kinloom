import {
  parseUiRecipeDetailResponse,
  parseUiRecipeListResponse,
  parseUiRecipeMutationResponse,
  parseUiRecipePhotoMutationResponse,
  parseUiRecipePhotosReorderResponse,
  parseUiRecipeStarResponse,
  parseUiRecipesByPersonResponse,
} from '../lib/recipes/apiParsers.js';
import type {
  UiCreateRecipePayload,
  UiRecipeDetailResponse,
  UiRecipeListResponse,
  UiRecipeMutationResponse,
  UiRecipePhotoMutationResponse,
  UiRecipePhotosReorderResponse,
  UiRecipeStarResponse,
  UiRecipesByPersonResponse,
  UiUpdateRecipePayload,
} from '../lib/recipes/apiSchemas.js';
import {
  buildRecipesListQueryString,
  filterStaticRecipes,
  type RecipesListQueryParams,
} from '../lib/recipes/catalogFilter.js';
import {
  countActiveRecipeComments,
  parseUiCreateRecipeCommentResponse,
  parseUiRecipeCommentsListResponse,
  parseUiUpdateRecipeCommentResponse,
  type UiCreateRecipeCommentPayload,
  type UiCreateRecipeCommentResponse,
  type UiRecipeComment,
  type UiRecipeCommentsListResponse,
  type UiUpdateRecipeCommentPayload,
  type UiUpdateRecipeCommentResponse,
} from '../lib/recipes/comments.js';
import type { UiRecipeCardSide, UiRecipeDetail, UiRecipePhoto } from '../lib/recipes/schemas.js';
import { ApiClientError } from './httpWiki/httpClient.js';
import { createHttpPluginApiClient, type PluginApiClient } from './pluginApiClient.js';

export interface UploadRecipePhotoInput {
  readonly file: File;
  readonly caption?: string;
  readonly card_side?: UiRecipeCardSide;
  readonly set_cover?: boolean;
  readonly sort_order?: number;
}

export interface UpdateRecipePhotoPatch {
  readonly caption?: string;
  readonly card_side?: UiRecipeCardSide;
  readonly sort_order?: number;
  readonly set_cover?: boolean;
}

export type { RecipesListQueryParams };
export type UiCookbookExportScope = 'all' | 'favorites' | 'filtered';
export type UiCookbookExportFormat = 'pdf' | 'epub' | 'json';
export type UiCookbookGroupBy = 'course' | 'ancestor';

export interface UiCookbookExportFilters {
  readonly q?: string | undefined;
  readonly course?: string | undefined;
  readonly era?: string | undefined;
  readonly tag?: string | undefined;
  readonly attributed_person_id?: string | undefined;
}

export interface UiCookbookExportRequest {
  readonly scope: UiCookbookExportScope;
  readonly format: UiCookbookExportFormat;
  readonly title?: string | undefined;
  readonly dedication?: string | undefined;
  readonly group_by: UiCookbookGroupBy;
  readonly include_photos: boolean;
  readonly include_stories: boolean;
  readonly filters?: UiCookbookExportFilters | undefined;
}

export interface UiCookbookExportResult {
  readonly blob: Blob;
  readonly filename: string;
  readonly contentType: string;
  readonly recipeCount: number | null;
  readonly truncated: boolean;
  readonly engine?: string | null | undefined;
  readonly embeddedPhotosCount?: number | null | undefined;
  readonly skippedPhotosCount?: number | null | undefined;
}

export interface RecipesClient {
  listRecipes(
    params?: RecipesListQueryParams,
    options?: { readonly signal?: AbortSignal }
  ): Promise<UiRecipeListResponse | null>;
  getRecipe(
    slugOrId: string,
    options?: { readonly signal?: AbortSignal }
  ): Promise<UiRecipeDetailResponse | null>;
  listRecipesByPerson(
    personId: string,
    options?: { readonly limit?: number; readonly signal?: AbortSignal }
  ): Promise<UiRecipesByPersonResponse | null>;
  createRecipe?(
    input: UiCreateRecipePayload,
    options?: { readonly signal?: AbortSignal }
  ): Promise<UiRecipeMutationResponse>;
  updateRecipe?(
    slugOrId: string,
    input: UiUpdateRecipePayload,
    options?: { readonly signal?: AbortSignal }
  ): Promise<UiRecipeMutationResponse>;
  deleteRecipe?(slugOrId: string, options?: { readonly signal?: AbortSignal }): Promise<void>;
  uploadRecipePhoto?(
    recipeSlugOrId: string,
    input: UploadRecipePhotoInput,
    options?: { readonly signal?: AbortSignal }
  ): Promise<UiRecipePhotoMutationResponse>;
  updateRecipePhoto?(
    recipeSlugOrId: string,
    photoId: string,
    patch: UpdateRecipePhotoPatch,
    options?: { readonly signal?: AbortSignal }
  ): Promise<UiRecipePhotoMutationResponse>;
  reorderRecipePhotos?(
    recipeSlugOrId: string,
    photoIds: readonly string[],
    options?: { readonly signal?: AbortSignal }
  ): Promise<UiRecipePhotosReorderResponse>;
  deleteRecipePhoto?(
    recipeSlugOrId: string,
    photoId: string,
    options?: { readonly signal?: AbortSignal }
  ): Promise<void>;
  starRecipe?(slugOrId: string, options?: { readonly signal?: AbortSignal }): Promise<UiRecipeStarResponse>;
  unstarRecipe?(slugOrId: string, options?: { readonly signal?: AbortSignal }): Promise<UiRecipeStarResponse>;
  listRecipeComments?(
    slugOrId: string,
    options?: { readonly signal?: AbortSignal }
  ): Promise<UiRecipeCommentsListResponse | null>;
  createRecipeComment?(
    slugOrId: string,
    input: UiCreateRecipeCommentPayload,
    options?: { readonly signal?: AbortSignal }
  ): Promise<UiCreateRecipeCommentResponse>;
  updateRecipeComment?(
    slugOrId: string,
    commentId: string,
    input: UiUpdateRecipeCommentPayload,
    options?: { readonly signal?: AbortSignal }
  ): Promise<UiUpdateRecipeCommentResponse>;
  deleteRecipeComment?(
    slugOrId: string,
    commentId: string,
    options?: { readonly signal?: AbortSignal }
  ): Promise<void>;
  exportCookbook?(
    request: UiCookbookExportRequest,
    options?: { readonly signal?: AbortSignal }
  ): Promise<UiCookbookExportResult>;
}

export interface HttpRecipesClientOptions {
  readonly apiBaseUrl?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly apiClient?: PluginApiClient | undefined;
  readonly credentials?: RequestCredentials | undefined;
}

/**
 * HTTP transport adapter for the opt-in Kinloom Family Recipe Sharing plugin.
 * Delegates all HTTP I/O through `PluginApiClient` so zero raw `/api/` fetches exist in UI views.
 */
export function createHttpRecipesClient(options: HttpRecipesClientOptions = {}): RecipesClient {
  const api =
    options.apiClient ??
    createHttpPluginApiClient({
      apiBaseUrl: options.apiBaseUrl,
      fetchImpl: options.fetchImpl,
      credentials: options.credentials,
    });

  const resolveMediaUrl = (url: string): string => (/^https?:\/\//i.test(url) ? url : api.resolveUrl(url));
  const resolveOptionalMediaUrl = (url: string | null): string | null =>
    url === null ? null : resolveMediaUrl(url);
  const resolvePhotoUrls = (photo: UiRecipePhoto): UiRecipePhoto => ({
    ...photo,
    url: resolveMediaUrl(photo.url),
  });
  const resolveRecipeSummaryUrls = <T extends { readonly cover_photo_url: string | null }>(recipe: T): T => ({
    ...recipe,
    cover_photo_url: resolveOptionalMediaUrl(recipe.cover_photo_url),
  });

  return {
    async listRecipes(
      params: RecipesListQueryParams = {},
      reqOptions?: { readonly signal?: AbortSignal }
    ): Promise<UiRecipeListResponse | null> {
      const qs = buildRecipesListQueryString(params);
      try {
        const parsed = await api.requestJson(`/api/plugins/recipes${qs}`, parseUiRecipeListResponse, {
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        });
        return {
          ...parsed,
          recipes: parsed.recipes.map(resolveRecipeSummaryUrls),
        };
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) {
          return null;
        }
        throw err;
      }
    },

    async getRecipe(
      slugOrId: string,
      reqOptions?: { readonly signal?: AbortSignal }
    ): Promise<UiRecipeDetailResponse | null> {
      try {
        const parsed = await api.requestJson(
          `/api/plugins/recipes/${encodeURIComponent(slugOrId)}`,
          parseUiRecipeDetailResponse,
          reqOptions?.signal ? { signal: reqOptions.signal } : {}
        );
        return {
          ...parsed,
          recipe: resolveRecipeSummaryUrls(parsed.recipe),
          photos: parsed.photos.map(resolvePhotoUrls),
        };
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) {
          return null;
        }
        throw err;
      }
    },

    async listRecipesByPerson(
      personId: string,
      reqOptions?: { readonly limit?: number; readonly signal?: AbortSignal }
    ): Promise<UiRecipesByPersonResponse | null> {
      const qs =
        reqOptions?.limit !== undefined
          ? `?limit=${Math.max(1, Math.min(100, Math.trunc(reqOptions.limit)))}`
          : '';
      try {
        const parsed = await api.requestJson(
          `/api/plugins/recipes/by-person/${encodeURIComponent(personId)}${qs}`,
          parseUiRecipesByPersonResponse,
          reqOptions?.signal ? { signal: reqOptions.signal } : {}
        );
        return {
          ...parsed,
          recipes: parsed.recipes.map(resolveRecipeSummaryUrls),
        };
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) {
          return null;
        }
        throw err;
      }
    },

    async createRecipe(
      input: UiCreateRecipePayload,
      reqOptions?: { readonly signal?: AbortSignal }
    ): Promise<UiRecipeMutationResponse> {
      const parsed = await api.requestJson('/api/plugins/recipes', parseUiRecipeMutationResponse, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
        ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
      });
      return {
        ...parsed,
        recipe: resolveRecipeSummaryUrls(parsed.recipe),
      };
    },

    async updateRecipe(
      slugOrId: string,
      input: UiUpdateRecipePayload,
      reqOptions?: { readonly signal?: AbortSignal }
    ): Promise<UiRecipeMutationResponse> {
      const parsed = await api.requestJson(
        `/api/plugins/recipes/${encodeURIComponent(slugOrId)}`,
        parseUiRecipeMutationResponse,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(input),
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
      return {
        ...parsed,
        recipe: resolveRecipeSummaryUrls(parsed.recipe),
      };
    },

    async deleteRecipe(slugOrId: string, reqOptions?: { readonly signal?: AbortSignal }): Promise<void> {
      await api.deleteNoContent(`/api/plugins/recipes/${encodeURIComponent(slugOrId)}`, reqOptions);
    },

    async uploadRecipePhoto(
      recipeSlugOrId: string,
      input: UploadRecipePhotoInput,
      reqOptions?: { readonly signal?: AbortSignal }
    ): Promise<UiRecipePhotoMutationResponse> {
      const formData = new FormData();
      formData.set('file', input.file, input.file.name);
      if (input.caption !== undefined && input.caption.trim().length > 0) {
        formData.set('caption', input.caption.trim());
      }
      if (input.card_side !== undefined) {
        formData.set('card_side', input.card_side);
      }
      if (input.set_cover) {
        formData.set('set_cover', 'true');
      }
      if (input.sort_order !== undefined) {
        formData.set('sort_order', String(input.sort_order));
      }
      const parsed = await api.uploadMultipart(
        `/api/plugins/recipes/${encodeURIComponent(recipeSlugOrId)}/photos`,
        formData,
        parseUiRecipePhotoMutationResponse,
        reqOptions
      );
      return {
        ...parsed,
        photo: resolvePhotoUrls(parsed.photo),
      };
    },

    async updateRecipePhoto(
      recipeSlugOrId: string,
      photoId: string,
      patch: UpdateRecipePhotoPatch,
      reqOptions?: { readonly signal?: AbortSignal }
    ): Promise<UiRecipePhotoMutationResponse> {
      const parsed = await api.requestJson(
        `/api/plugins/recipes/${encodeURIComponent(recipeSlugOrId)}/photos/${encodeURIComponent(photoId)}`,
        parseUiRecipePhotoMutationResponse,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(patch),
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
      return {
        ...parsed,
        photo: resolvePhotoUrls(parsed.photo),
      };
    },

    async reorderRecipePhotos(
      recipeSlugOrId: string,
      photoIds: readonly string[],
      reqOptions?: { readonly signal?: AbortSignal }
    ): Promise<UiRecipePhotosReorderResponse> {
      const parsed = await api.requestJson(
        `/api/plugins/recipes/${encodeURIComponent(recipeSlugOrId)}/photos/reorder`,
        parseUiRecipePhotosReorderResponse,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ photo_ids: photoIds }),
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
      return {
        ...parsed,
        photos: parsed.photos.map(resolvePhotoUrls),
      };
    },

    async deleteRecipePhoto(
      recipeSlugOrId: string,
      photoId: string,
      reqOptions?: { readonly signal?: AbortSignal }
    ): Promise<void> {
      await api.deleteNoContent(
        `/api/plugins/recipes/${encodeURIComponent(recipeSlugOrId)}/photos/${encodeURIComponent(photoId)}`,
        reqOptions
      );
    },

    async starRecipe(
      slugOrId: string,
      reqOptions?: { readonly signal?: AbortSignal }
    ): Promise<UiRecipeStarResponse> {
      return api.requestJson(
        `/api/plugins/recipes/${encodeURIComponent(slugOrId)}/star`,
        parseUiRecipeStarResponse,
        {
          method: 'POST',
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
    },

    async unstarRecipe(
      slugOrId: string,
      reqOptions?: { readonly signal?: AbortSignal }
    ): Promise<UiRecipeStarResponse> {
      return api.requestJson(
        `/api/plugins/recipes/${encodeURIComponent(slugOrId)}/star`,
        parseUiRecipeStarResponse,
        {
          method: 'DELETE',
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
    },

    async listRecipeComments(
      slugOrId: string,
      reqOptions?: { readonly signal?: AbortSignal }
    ): Promise<UiRecipeCommentsListResponse | null> {
      try {
        return await api.requestJson(
          `/api/plugins/recipes/${encodeURIComponent(slugOrId)}/comments`,
          parseUiRecipeCommentsListResponse,
          reqOptions?.signal ? { signal: reqOptions.signal } : {}
        );
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) {
          return null;
        }
        throw err;
      }
    },

    async createRecipeComment(
      slugOrId: string,
      input: UiCreateRecipeCommentPayload,
      reqOptions?: { readonly signal?: AbortSignal }
    ): Promise<UiCreateRecipeCommentResponse> {
      return api.requestJson(
        `/api/plugins/recipes/${encodeURIComponent(slugOrId)}/comments`,
        parseUiCreateRecipeCommentResponse,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            body_md: input.body_md,
            parent_comment_id: input.parent_comment_id ?? null,
          }),
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
    },

    async updateRecipeComment(
      slugOrId: string,
      commentId: string,
      input: UiUpdateRecipeCommentPayload,
      reqOptions?: { readonly signal?: AbortSignal }
    ): Promise<UiUpdateRecipeCommentResponse> {
      return api.requestJson(
        `/api/plugins/recipes/${encodeURIComponent(slugOrId)}/comments/${encodeURIComponent(commentId)}`,
        parseUiUpdateRecipeCommentResponse,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ body_md: input.body_md }),
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
    },

    async deleteRecipeComment(
      slugOrId: string,
      commentId: string,
      reqOptions?: { readonly signal?: AbortSignal }
    ): Promise<void> {
      await api.deleteNoContent(
        `/api/plugins/recipes/${encodeURIComponent(slugOrId)}/comments/${encodeURIComponent(commentId)}`,
        reqOptions
      );
    },

    async exportCookbook(
      request: UiCookbookExportRequest,
      reqOptions?: { readonly signal?: AbortSignal }
    ): Promise<UiCookbookExportResult> {
      if (!api.requestBlob) {
        throw new ApiClientError(501, 'NOT_SUPPORTED', 'Cookbook download is not supported by this client.');
      }
      const res = await api.requestBlob('/api/plugins/recipes/export/cookbook', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(request),
        ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
      });
      const fallbackSlug = slugifyCookbookFilename(request.title ?? 'family-cookbook');
      const parseOptionalHeaderInt = (headerName: string): number | null => {
        const raw = res.headers.get(headerName);
        if (raw === null) {
          return null;
        }
        const parsed = Number.parseInt(raw, 10);
        return Number.isFinite(parsed) ? parsed : null;
      };
      const rawEngine = res.headers.get('x-kinloom-cookbook-engine')?.trim() || null;
      return {
        blob: res.blob,
        filename: res.filename ?? `${fallbackSlug}.${request.format}`,
        contentType: res.contentType,
        recipeCount: parseOptionalHeaderInt('x-kinloom-cookbook-recipe-count'),
        truncated: res.headers.get('x-kinloom-cookbook-truncated') === 'true',
        engine: rawEngine,
        embeddedPhotosCount: parseOptionalHeaderInt('x-kinloom-cookbook-embedded-photos'),
        skippedPhotosCount: parseOptionalHeaderInt('x-kinloom-cookbook-skipped-photos'),
      };
    },
  };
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

function slugifyCookbookFilename(raw: string): string {
  return trimDashes(raw.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-')) || 'family-cookbook';
}

export interface StaticRecipesClientOptions {
  readonly recipes: readonly UiRecipeDetail[];
  readonly photosByRecipeId?: Readonly<Record<string, readonly UiRecipePhoto[]>> | undefined;
  readonly commentsByRecipeId?: Readonly<Record<string, readonly UiRecipeComment[]>> | undefined;
  readonly showHomeWidget?: boolean | undefined;
}

/**
 * Pure in-memory RecipesClient for static archives, tests, and offline previews.
 */
export function createStaticRecipesClient(options: StaticRecipesClientOptions): RecipesClient {
  const showHomeWidget = options.showHomeWidget ?? true;
  const photosMap = options.photosByRecipeId ?? {};
  const commentsMap = options.commentsByRecipeId ?? {};

  return {
    async listRecipes(params: RecipesListQueryParams = {}): Promise<UiRecipeListResponse> {
      return filterStaticRecipes(options.recipes, params, showHomeWidget);
    },

    async getRecipe(slugOrId: string): Promise<UiRecipeDetailResponse | null> {
      const found = options.recipes.find((r) => r.slug === slugOrId || r.id === slugOrId);
      if (!found) {
        return null;
      }
      return {
        recipe: found,
        photos: [...(photosMap[found.id] ?? [])],
        viewer_has_starred: found.viewer_has_starred,
        permissions: {
          can_edit: false,
          can_delete: false,
          can_upload: false,
          can_star: false,
          can_comment: false,
        },
      };
    },

    async listRecipesByPerson(
      personId: string,
      reqOptions?: { readonly limit?: number }
    ): Promise<UiRecipesByPersonResponse> {
      const result = filterStaticRecipes(
        options.recipes,
        {
          attributed_person_id: personId,
          sort: 'stars',
          limit: reqOptions?.limit ?? 12,
        },
        showHomeWidget
      );
      return {
        person_id: personId,
        recipes: result.recipes,
        total: result.total,
      };
    },

    async listRecipeComments(slugOrId: string): Promise<UiRecipeCommentsListResponse | null> {
      const found = options.recipes.find((r) => r.slug === slugOrId || r.id === slugOrId);
      if (!found) {
        return null;
      }
      const comments = [...(commentsMap[found.id] ?? [])];
      return {
        recipe_id: found.id,
        comments,
        comment_count: countActiveRecipeComments(comments),
        permissions: { can_comment: false },
      };
    },

    async exportCookbook(request: UiCookbookExportRequest): Promise<UiCookbookExportResult> {
      const listParams: RecipesListQueryParams = {
        limit: 150,
        offset: 0,
        ...(request.scope === 'favorites' ? { favorites: true } : {}),
        ...(request.scope === 'filtered' && request.filters
          ? {
              ...(request.filters.q ? { q: request.filters.q } : {}),
              ...(request.filters.course
                ? { course: request.filters.course as RecipesListQueryParams['course'] }
                : {}),
              ...(request.filters.era ? { era: request.filters.era } : {}),
              ...(request.filters.tag ? { tag: request.filters.tag } : {}),
              ...(request.filters.attributed_person_id
                ? { attributed_person_id: request.filters.attributed_person_id }
                : {}),
            }
          : {}),
      };
      const filtered = filterStaticRecipes(options.recipes, listParams, showHomeWidget);
      const title = request.title?.trim() || 'Family Cookbook';
      const payload = {
        schema_version: '1.0.0',
        title,
        dedication: request.dedication?.trim() ?? '',
        group_by: request.group_by,
        include_photos: request.include_photos,
        include_stories: request.include_stories,
        total_recipes: filtered.recipes.length,
        recipes: filtered.recipes,
      };
      const slug = slugifyCookbookFilename(title);
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json; charset=utf-8',
      });
      return {
        blob,
        filename: `${slug}.json`,
        contentType: 'application/json; charset=utf-8',
        recipeCount: filtered.recipes.length,
        truncated: false,
      };
    },
  };
}
