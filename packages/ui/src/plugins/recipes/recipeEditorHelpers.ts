import { isArchiveApiError } from '@kinloom/core';
import type React from 'react';
import type { ArchivalLightboxItem } from '../../components/ArchivalLightbox.js';
import { parseUiRecipeVersionConflict } from '../../lib/recipes/apiParsers.js';
import type { UiRecipeVersionConflictDetails } from '../../lib/recipes/apiSchemas.js';
import {
  extractRecipeApiFieldErrors,
  type RecipeEditorDraft,
  type RecipeFieldErrors,
} from '../../lib/recipes/editorDraft.js';
import { UI_RECIPE_CARD_SIDE_LABELS, type UiRecipePhoto } from '../../lib/recipes/schemas.js';
import { formatRecipePhotoAlt } from './culinaryFormat.js';

export interface EditorFieldRefs {
  readonly titleInputRef: React.RefObject<HTMLInputElement | null>;
  readonly slugInputRef: React.RefObject<HTMLInputElement | null>;
  readonly prepInputRef: React.RefObject<HTMLInputElement | null>;
  readonly cookInputRef: React.RefObject<HTMLInputElement | null>;
  readonly ingredientItemRefs: React.RefObject<Map<string, HTMLInputElement | null>>;
  readonly stepTextareaRefs: React.RefObject<Map<string, HTMLTextAreaElement | null>>;
}

export function buildEditorLightboxItems(
  photos: readonly UiRecipePhoto[],
  recipeTitle: string
): readonly ArchivalLightboxItem[] {
  return photos.map((photo) => {
    const sideLabel = UI_RECIPE_CARD_SIDE_LABELS[photo.card_side];
    const dimensions =
      photo.width !== null && photo.height !== null ? ` · ${photo.width}×${photo.height}` : '';
    const visibleCaption = photo.caption || sideLabel;
    return {
      id: photo.id,
      url: photo.url,
      alt: formatRecipePhotoAlt(recipeTitle || 'Family recipe', photo.card_side, visibleCaption),
      caption: visibleCaption,
      meta: `${sideLabel}${dimensions} · Uploaded by ${photo.uploaded_by_name}`,
    };
  });
}

export function focusInvalidEditorField(
  errors: Readonly<RecipeFieldErrors>,
  draft: RecipeEditorDraft,
  refs: EditorFieldRefs
): void {
  if (errors.title) {
    refs.titleInputRef.current?.focus();
    return;
  }
  if (errors.slug) {
    refs.slugInputRef.current?.focus();
    return;
  }
  if (errors.prep_minutes) {
    refs.prepInputRef.current?.focus();
    return;
  }
  if (errors.cook_minutes) {
    refs.cookInputRef.current?.focus();
    return;
  }
  const firstKey = Object.keys(errors)[0];
  if (!firstKey) {
    return;
  }
  const ingMatch = /^ingredients\.(\d+)\.item$/.exec(firstKey);
  if (ingMatch) {
    const row = draft.ingredients[Number(ingMatch[1])];
    if (row) {
      refs.ingredientItemRefs.current.get(row.id)?.focus();
    }
    return;
  }
  const stepMatch = /^steps\.(\d+)\.instruction$/.exec(firstKey);
  if (stepMatch) {
    const row = draft.steps[Number(stepMatch[1])];
    if (row) {
      refs.stepTextareaRefs.current.get(row.id)?.focus();
    }
  }
}

export type ClassifiedSubmitError =
  | { readonly kind: 'conflict'; readonly conflict: UiRecipeVersionConflictDetails }
  | { readonly kind: 'slug'; readonly message: string }
  | {
      readonly kind: 'fields';
      readonly fieldErrors: Readonly<RecipeFieldErrors>;
      readonly message: string;
    }
  | { readonly kind: 'form'; readonly message: string };

export function classifyRecipeSubmitError(err: unknown): ClassifiedSubmitError {
  if (!isArchiveApiError(err)) {
    return {
      kind: 'form',
      message: err instanceof Error ? err.message : 'Unable to save this recipe right now.',
    };
  }
  const apiMessage = err.message ?? 'Unable to save this recipe right now.';
  if (err.status === 409 && err.code === 'RECIPE_VERSION_CONFLICT') {
    const parsedConflict = parseUiRecipeVersionConflict(err.details);
    if (parsedConflict) {
      return { kind: 'conflict', conflict: parsedConflict };
    }
  }
  if (err.status === 409 && err.code === 'RECIPE_SLUG_CONFLICT') {
    return { kind: 'slug', message: apiMessage };
  }
  if (err.status === 400) {
    const apiFields = extractRecipeApiFieldErrors(err.details);
    if (Object.keys(apiFields).length > 0) {
      return { kind: 'fields', fieldErrors: apiFields, message: apiMessage };
    }
  }
  return { kind: 'form', message: apiMessage };
}
