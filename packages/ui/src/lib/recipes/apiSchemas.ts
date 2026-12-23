import { z } from 'zod';
import {
  type UiRecipeCourse,
  UiRecipeCourseSchema,
  UiRecipeDetailSchema,
  type UiRecipeIngredient,
  UiRecipePermissionsSchema,
  UiRecipePhotoSchema,
  type UiRecipeStep,
  UiRecipeSummarySchema,
} from './schemas.js';

export const UiRecipeListResponseSchema = z.object({
  recipes: z.array(UiRecipeSummarySchema),
  total: z.number().int().min(0),
  limit: z.number().int().min(1).default(40),
  offset: z.number().int().min(0).default(0),
  facets: z.object({
    courses: z.array(UiRecipeCourseSchema),
    tags: z.array(z.string()),
  }),
  display: z
    .object({
      show_home_widget: z.boolean(),
    })
    .optional(),
  permissions: z
    .object({
      can_create: z.boolean(),
      can_star: z.boolean().optional(),
    })
    .optional(),
});
export type UiRecipeListResponse = z.infer<typeof UiRecipeListResponseSchema>;

export const UiRecipeMutationResponseSchema = z.object({
  recipe: UiRecipeDetailSchema,
  permissions: UiRecipePermissionsSchema.optional(),
});
export type UiRecipeMutationResponse = z.infer<typeof UiRecipeMutationResponseSchema>;

export const UiRecipeVersionConflictDetailsSchema = z.object({
  expected_version: z.number().int().min(1),
  server_version: z.number().int().min(1),
  server_updated_at: z.string().min(1),
  server_updated_by_name: z.string(),
  server_recipe: UiRecipeDetailSchema,
});
export type UiRecipeVersionConflictDetails = z.infer<typeof UiRecipeVersionConflictDetailsSchema>;

export interface UiCreateRecipePayload {
  readonly title: string;
  readonly slug?: string;
  readonly summary: string;
  readonly story_md: string;
  readonly ingredients: readonly UiRecipeIngredient[];
  readonly steps: readonly UiRecipeStep[];
  readonly prep_minutes: number | null;
  readonly cook_minutes: number | null;
  readonly servings: string;
  readonly course: UiRecipeCourse;
  readonly tags: readonly string[];
  readonly provenance_note: string;
  readonly source_era: string;
  readonly attributed_person_id: string | null;
}

export interface UiUpdateRecipePayload extends UiCreateRecipePayload {
  readonly expected_version: number;
}

export const UiRecipeMediaLimitsSchema = z.object({
  max_photo_mb: z.number().int().min(1).max(25),
  max_photos_per_recipe: z.number().int().min(1).max(30),
});
export type UiRecipeMediaLimits = z.infer<typeof UiRecipeMediaLimitsSchema>;

export const UiRecipeDetailResponseSchema = z.object({
  recipe: UiRecipeDetailSchema,
  photos: z.array(UiRecipePhotoSchema),
  viewer_has_starred: z.boolean(),
  permissions: UiRecipePermissionsSchema,
  media_limits: UiRecipeMediaLimitsSchema.optional(),
});
export type UiRecipeDetailResponse = z.infer<typeof UiRecipeDetailResponseSchema>;

export const UiRecipePhotoMutationResponseSchema = z.object({
  photo: UiRecipePhotoSchema,
  cover_photo_id: z.string().nullable(),
  cover_photo_url: z.string().nullable().optional(),
});
export type UiRecipePhotoMutationResponse = z.infer<typeof UiRecipePhotoMutationResponseSchema>;

export const UiRecipePhotosReorderResponseSchema = z.object({
  photos: z.array(UiRecipePhotoSchema),
});
export type UiRecipePhotosReorderResponse = z.infer<typeof UiRecipePhotosReorderResponseSchema>;

export const UiRecipesByPersonResponseSchema = z.object({
  person_id: z.string().min(1),
  recipes: z.array(UiRecipeSummarySchema),
  total: z.number().int().min(0),
  permissions: z
    .object({
      can_star: z.boolean(),
    })
    .optional(),
});
export type UiRecipesByPersonResponse = z.infer<typeof UiRecipesByPersonResponseSchema>;

export const UiRecipeStarResponseSchema = z.object({
  recipe_id: z.string().min(1),
  star_count: z.number().int().min(0),
  viewer_has_starred: z.boolean(),
});
export type UiRecipeStarResponse = z.infer<typeof UiRecipeStarResponseSchema>;
