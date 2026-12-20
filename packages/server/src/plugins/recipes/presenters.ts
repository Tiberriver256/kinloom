import { type EntityReadStore, entityLookupCompositeKey, type StoredEntityRecord } from '@kinloom/core';
import { z } from 'zod';
import { KinloomHttpError } from '../../errors.js';
import type { RecipeCourse, RecipePhotoRecord, RecipeRecord } from './schemas.js';

export const RECIPES_API_PREFIX = '/api/plugins/recipes';

export interface PublicRecipeAncestorRef {
  readonly id: string;
  readonly slug: string;
  readonly full_name: string;
}

export interface PublicRecipePhoto {
  readonly id: string;
  readonly recipe_id: string;
  readonly url: string;
  readonly mime_type: RecipePhotoRecord['mime_type'];
  readonly size_bytes: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly orientation: number;
  readonly caption: string;
  readonly card_side: RecipePhotoRecord['card_side'];
  readonly sort_order: number;
  readonly uploaded_by_name: string;
  readonly created_at: string;
}

export interface PublicRecipeSummary {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly prep_minutes: number | null;
  readonly cook_minutes: number | null;
  readonly servings: string;
  readonly course: RecipeCourse;
  readonly tags: readonly string[];
  readonly provenance_note: string;
  readonly source_era: string;
  readonly attributed_person_id: string | null;
  readonly attributed_person: PublicRecipeAncestorRef | null;
  readonly cover_photo_id: string | null;
  readonly cover_photo_url: string | null;
  readonly star_count: number;
  readonly comment_count: number;
  readonly viewer_has_starred: boolean;
  readonly version: number;
  readonly created_by_name: string;
  readonly updated_by_name: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface PublicRecipeDetail extends PublicRecipeSummary {
  readonly story_md: string;
  readonly ingredients: RecipeRecord['ingredients'];
  readonly steps: RecipeRecord['steps'];
}

export interface PublicRecipePermissions {
  readonly can_edit: boolean;
  readonly can_delete: boolean;
  readonly can_upload: boolean;
  readonly can_star: boolean;
  readonly can_comment: boolean;
}

export const ReorderPhotosBodySchema = z.object({
  photo_ids: z.array(z.string().trim().min(1).max(64)).min(1).max(60),
});

export function parseOptionalIntParam(
  raw: string | null,
  name: string,
  min: number,
  max: number
): number | undefined {
  if (raw === null || raw.trim() === '') {
    return undefined;
  }
  if (!/^\d+$/.test(raw.trim())) {
    throw new KinloomHttpError(400, 'VALIDATION_ERROR', `Query parameter '${name}' must be an integer.`);
  }
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new KinloomHttpError(
      400,
      'VALIDATION_ERROR',
      `Query parameter '${name}' must be between ${min} and ${max}.`
    );
  }
  return value;
}

export function buildPhotoUrl(photoId: string): string {
  return `${RECIPES_API_PREFIX}/photos/${encodeURIComponent(photoId)}`;
}

export function toPublicRecipePhoto(photo: RecipePhotoRecord): PublicRecipePhoto {
  return {
    id: photo.id,
    recipe_id: photo.recipe_id,
    url: buildPhotoUrl(photo.id),
    mime_type: photo.mime_type,
    size_bytes: photo.size_bytes,
    width: photo.width,
    height: photo.height,
    orientation: photo.orientation,
    caption: photo.caption,
    card_side: photo.card_side,
    sort_order: photo.sort_order,
    uploaded_by_name: photo.uploaded_by_name,
    created_at: photo.created_at,
  };
}

export function toPublicRecipeSummary(
  recipe: RecipeRecord,
  viewerHasStarred: boolean,
  ancestorRef: PublicRecipeAncestorRef | null
): PublicRecipeSummary {
  return {
    id: recipe.id,
    slug: recipe.slug,
    title: recipe.title,
    summary: recipe.summary,
    prep_minutes: recipe.prep_minutes,
    cook_minutes: recipe.cook_minutes,
    servings: recipe.servings,
    course: recipe.course,
    tags: recipe.tags,
    provenance_note: recipe.provenance_note,
    source_era: recipe.source_era,
    attributed_person_id: ancestorRef ? ancestorRef.id : null,
    attributed_person: ancestorRef,
    cover_photo_id: recipe.cover_photo_id,
    cover_photo_url: recipe.cover_photo_id ? buildPhotoUrl(recipe.cover_photo_id) : null,
    star_count: recipe.star_count,
    comment_count: recipe.comment_count,
    viewer_has_starred: viewerHasStarred,
    version: recipe.version,
    created_by_name: recipe.created_by_name,
    updated_by_name: recipe.updated_by_name,
    created_at: recipe.created_at,
    updated_at: recipe.updated_at,
  };
}

export function toPublicRecipeDetail(
  recipe: RecipeRecord,
  viewerHasStarred: boolean,
  ancestorRef: PublicRecipeAncestorRef | null
): PublicRecipeDetail {
  return {
    ...toPublicRecipeSummary(recipe, viewerHasStarred, ancestorRef),
    story_md: recipe.story_md,
    ingredients: recipe.ingredients,
    steps: recipe.steps,
  };
}

const AncestorPersonDataSchema = z.object({
  id: z.string().min(1),
  slug: z.string().min(1),
  full_name: z.string().min(1),
  is_living: z.boolean().optional(),
});

/**
 * Resolves public deceased ancestor attribution refs for a set of person IDs.
 * Living-person privacy filter: pre-filters `livingPersonIds` before any store lookup
 * and strips deleted records, non-person entities, records with `is_living === true`,
 * and records with `full_name === 'Living'`. Uses `getEntitiesBatch` in one round-trip
 * when supported by the store, falling back to parallel `getEntity` calls otherwise.
 */
export async function resolveDeceasedAncestorRefs(
  personIds: Iterable<string>,
  entityStore: Pick<EntityReadStore, 'getEntity' | 'getEntitiesBatch'>,
  livingPersonIds: ReadonlySet<string>
): Promise<Map<string, PublicRecipeAncestorRef>> {
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  for (const id of personIds) {
    if (id.length > 0 && !livingPersonIds.has(id) && !seen.has(id)) {
      seen.add(id);
      uniqueIds.push(id);
    }
  }
  const resolved = new Map<string, PublicRecipeAncestorRef>();
  if (uniqueIds.length === 0) {
    return resolved;
  }

  const entitiesByPersonId = new Map<string, StoredEntityRecord | null>();
  if (entityStore.getEntitiesBatch) {
    const batchRows = await entityStore.getEntitiesBatch(
      uniqueIds.map((entityId) => ({ entityType: 'person' as const, entityId }))
    );
    for (const personId of uniqueIds) {
      entitiesByPersonId.set(personId, batchRows.get(entityLookupCompositeKey('person', personId)) ?? null);
    }
  } else {
    const fetched = await Promise.all(
      uniqueIds.map(async (personId) => ({
        personId,
        entity: await entityStore.getEntity('person', personId),
      }))
    );
    for (const { personId, entity } of fetched) {
      entitiesByPersonId.set(personId, entity);
    }
  }

  for (const [personId, entity] of entitiesByPersonId) {
    if (
      !entity ||
      entity.deleted_at !== null ||
      !('entity_type' in entity) ||
      entity.entity_type !== 'person'
    ) {
      continue;
    }
    const parsed = AncestorPersonDataSchema.safeParse(entity.data);
    if (!parsed.success) {
      continue;
    }
    const person = parsed.data;
    if (person.is_living === true || person.full_name === 'Living' || livingPersonIds.has(person.id)) {
      continue;
    }
    resolved.set(personId, {
      id: person.id,
      slug: person.slug,
      full_name: person.full_name,
    });
  }
  return resolved;
}

export function parseOptionalMultipartSortOrder(raw: unknown): number | undefined {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  if (typeof raw !== 'string') {
    throw new KinloomHttpError(400, 'VALIDATION_ERROR', "Field 'sort_order' must be an integer string.");
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    return undefined;
  }
  if (!/^\d+$/.test(trimmed)) {
    throw new KinloomHttpError(400, 'VALIDATION_ERROR', "Field 'sort_order' must be an integer.");
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 0 || value > 1000) {
    throw new KinloomHttpError(400, 'VALIDATION_ERROR', "Field 'sort_order' must be between 0 and 1000.");
  }
  return value;
}

export function parseOptionalMultipartBoolean(raw: unknown, fieldName: string): boolean {
  if (raw === null || raw === undefined) {
    return false;
  }
  if (typeof raw !== 'string') {
    throw new KinloomHttpError(400, 'VALIDATION_ERROR', `Field '${fieldName}' must be 'true' or 'false'.`);
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === '' || normalized === 'false' || normalized === '0') {
    return false;
  }
  if (normalized === 'true' || normalized === '1') {
    return true;
  }
  throw new KinloomHttpError(400, 'VALIDATION_ERROR', `Field '${fieldName}' must be 'true' or 'false'.`);
}
