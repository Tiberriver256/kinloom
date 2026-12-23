import {
  type UiRecipeDetailResponse,
  UiRecipeDetailResponseSchema,
  type UiRecipeListResponse,
  UiRecipeListResponseSchema,
  type UiRecipeMutationResponse,
  UiRecipeMutationResponseSchema,
  type UiRecipePhotoMutationResponse,
  UiRecipePhotoMutationResponseSchema,
  type UiRecipePhotosReorderResponse,
  UiRecipePhotosReorderResponseSchema,
  type UiRecipeStarResponse,
  UiRecipeStarResponseSchema,
  type UiRecipesByPersonResponse,
  UiRecipesByPersonResponseSchema,
  type UiRecipeVersionConflictDetails,
  UiRecipeVersionConflictDetailsSchema,
} from './apiSchemas.js';

export function parseUiRecipeListResponse(raw: unknown): UiRecipeListResponse {
  return UiRecipeListResponseSchema.parse(raw);
}

export function parseUiRecipeDetailResponse(raw: unknown): UiRecipeDetailResponse {
  return UiRecipeDetailResponseSchema.parse(raw);
}

export function parseUiRecipePhotoMutationResponse(raw: unknown): UiRecipePhotoMutationResponse {
  return UiRecipePhotoMutationResponseSchema.parse(raw);
}

export function parseUiRecipePhotosReorderResponse(raw: unknown): UiRecipePhotosReorderResponse {
  return UiRecipePhotosReorderResponseSchema.parse(raw);
}

export function parseUiRecipesByPersonResponse(raw: unknown): UiRecipesByPersonResponse {
  return UiRecipesByPersonResponseSchema.parse(raw);
}

export function parseUiRecipeStarResponse(raw: unknown): UiRecipeStarResponse {
  return UiRecipeStarResponseSchema.parse(raw);
}

export interface RecipeStarState {
  readonly star_count: number;
  readonly viewer_has_starred: boolean;
}

export function computeOptimisticStarState(
  current: RecipeStarState,
  targetStarred: boolean
): RecipeStarState {
  if (current.viewer_has_starred === targetStarred) {
    return current;
  }
  return {
    viewer_has_starred: targetStarred,
    star_count: Math.max(0, current.star_count + (targetStarred ? 1 : -1)),
  };
}

export function parseUiRecipeMutationResponse(raw: unknown): UiRecipeMutationResponse {
  return UiRecipeMutationResponseSchema.parse(raw);
}

export function parseUiRecipeVersionConflict(details: unknown): UiRecipeVersionConflictDetails | null {
  const parsed = UiRecipeVersionConflictDetailsSchema.safeParse(details);
  return parsed.success ? parsed.data : null;
}
