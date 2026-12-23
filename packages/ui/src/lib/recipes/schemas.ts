import { z } from 'zod';

export const UI_RECIPE_COURSES = [
  'breakfast',
  'appetizer',
  'soup_salad',
  'main',
  'side',
  'bread',
  'dessert',
  'beverage',
  'preserve',
  'other',
] as const;

export const UiRecipeCourseSchema = z.enum(UI_RECIPE_COURSES);
export type UiRecipeCourse = z.infer<typeof UiRecipeCourseSchema>;

export const UI_RECIPE_COURSE_LABELS: Readonly<Record<UiRecipeCourse, string>> = {
  breakfast: 'Breakfast',
  appetizer: 'Appetizer',
  soup_salad: 'Soup & Salad',
  main: 'Main Dish',
  side: 'Side Dish',
  bread: 'Bread & Baking',
  dessert: 'Dessert',
  beverage: 'Beverage',
  preserve: 'Preserve & Pantry',
  other: 'Family Classic',
};

export const UI_RECIPE_SORT_MODES = ['stars', 'most_starred', 'newest', 'alpha'] as const;
export const UiRecipeSortModeSchema = z.enum(UI_RECIPE_SORT_MODES);
export type UiRecipeSortMode = z.infer<typeof UiRecipeSortModeSchema>;

export const UI_RECIPE_CARD_SIDES = ['front', 'back', 'page', 'dish', 'other'] as const;
export const UiRecipeCardSideSchema = z.enum(UI_RECIPE_CARD_SIDES);
export type UiRecipeCardSide = z.infer<typeof UiRecipeCardSideSchema>;

export const UI_RECIPE_CARD_SIDE_LABELS: Readonly<Record<UiRecipeCardSide, string>> = {
  front: 'Card Front',
  back: 'Card Back',
  page: 'Cookbook Page',
  dish: 'Finished Dish',
  other: 'Archive Photo',
};

export const UiRecipeIngredientSchema = z.object({
  id: z.string().min(1),
  quantity: z.string().default(''),
  unit: z.string().default(''),
  item: z.string().min(1),
  note: z.string().default(''),
  group: z.string().default(''),
});
export type UiRecipeIngredient = z.infer<typeof UiRecipeIngredientSchema>;

export const UiRecipeStepSchema = z.object({
  id: z.string().min(1),
  instruction: z.string().min(1),
  note: z.string().default(''),
});
export type UiRecipeStep = z.infer<typeof UiRecipeStepSchema>;

export const UiRecipeAncestorRefSchema = z.object({
  id: z.string().min(1),
  slug: z.string().min(1),
  full_name: z.string().min(1),
});
export type UiRecipeAncestorRef = z.infer<typeof UiRecipeAncestorRefSchema>;

export const UiRecipePhotoSchema = z.object({
  id: z.string().min(1),
  recipe_id: z.string().min(1),
  url: z.string().min(1),
  mime_type: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  size_bytes: z.number().int().min(1),
  width: z.number().int().min(1).nullable(),
  height: z.number().int().min(1).nullable(),
  orientation: z.number().int().min(1).max(8),
  caption: z.string(),
  card_side: UiRecipeCardSideSchema,
  sort_order: z.number().int(),
  uploaded_by_name: z.string(),
  created_at: z.string().min(1),
});
export type UiRecipePhoto = z.infer<typeof UiRecipePhotoSchema>;

export const UiRecipePermissionsSchema = z.object({
  can_edit: z.boolean(),
  can_delete: z.boolean(),
  can_upload: z.boolean(),
  can_star: z.boolean(),
  can_comment: z.boolean(),
});
export type UiRecipePermissions = z.infer<typeof UiRecipePermissionsSchema>;

export const UiRecipeSummarySchema = z.object({
  id: z.string().min(1),
  slug: z.string().min(1),
  title: z.string().min(1),
  summary: z.string(),
  prep_minutes: z.number().int().min(0).nullable(),
  cook_minutes: z.number().int().min(0).nullable(),
  servings: z.string(),
  course: UiRecipeCourseSchema,
  tags: z.array(z.string()),
  provenance_note: z.string(),
  source_era: z.string(),
  attributed_person_id: z.string().nullable(),
  attributed_person: UiRecipeAncestorRefSchema.nullable(),
  cover_photo_id: z.string().nullable(),
  cover_photo_url: z.string().nullable(),
  star_count: z.number().int().min(0),
  comment_count: z.number().int().min(0),
  viewer_has_starred: z.boolean(),
  version: z.number().int().min(1),
  created_by_name: z.string(),
  updated_by_name: z.string(),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
});
export type UiRecipeSummary = z.infer<typeof UiRecipeSummarySchema>;

export const UiRecipeDetailSchema = UiRecipeSummarySchema.extend({
  story_md: z.string(),
  ingredients: z.array(UiRecipeIngredientSchema),
  steps: z.array(UiRecipeStepSchema),
});
export type UiRecipeDetail = z.infer<typeof UiRecipeDetailSchema>;
