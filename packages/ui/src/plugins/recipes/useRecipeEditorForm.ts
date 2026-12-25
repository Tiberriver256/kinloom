import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStatusAnnouncement } from '../../components/StatusAnnouncer.js';
import type {
  UiCreateRecipePayload,
  UiRecipeVersionConflictDetails,
  UiUpdateRecipePayload,
} from '../../lib/recipes/apiSchemas.js';
import {
  createEmptyIngredientDraft,
  createEmptyRecipeDraft,
  createEmptyStepDraft,
  isRecipeDraftDirty,
  type RecipeEditorDraft,
  type RecipeFieldErrors,
  recipeDetailToEditorDraft,
  validateRecipeDraft,
} from '../../lib/recipes/editorDraft.js';
import type { UiRecipeDetail } from '../../lib/recipes/schemas.js';
import {
  classifyRecipeSubmitError,
  type EditorFieldRefs,
  focusInvalidEditorField,
} from './recipeEditorHelpers.js';

export interface UseRecipeEditorFormOptions {
  readonly mode: 'create' | 'edit';
  readonly initialRecipe: UiRecipeDetail | null;
  readonly onDirtyChange?: (dirty: boolean) => void;
  readonly onSubmitCreate?: (payload: UiCreateRecipePayload) => Promise<UiRecipeDetail>;
  readonly onSubmitUpdate?: (payload: UiUpdateRecipePayload) => Promise<UiRecipeDetail>;
  readonly onSaved: (recipe: UiRecipeDetail) => void;
}

export function useRecipeEditorForm({
  mode,
  initialRecipe,
  onDirtyChange,
  onSubmitCreate,
  onSubmitUpdate,
  onSaved,
}: UseRecipeEditorFormOptions) {
  const initialDraft = useMemo(
    () => (initialRecipe ? recipeDetailToEditorDraft(initialRecipe) : createEmptyRecipeDraft()),
    [initialRecipe]
  );

  const [baseline, setBaseline] = useState<RecipeEditorDraft>(initialDraft);
  const [draft, setDraft] = useState<RecipeEditorDraft>(initialDraft);
  const [expectedVersion, setExpectedVersion] = useState<number>(initialRecipe?.version ?? 1);
  const [fieldErrors, setFieldErrors] = useState<Readonly<RecipeFieldErrors>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<UiRecipeVersionConflictDetails | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const {
    message: statusAnnouncement,
    announce: announceStatus,
    clear: clearStatus,
  } = useStatusAnnouncement();
  const { message: errorAnnouncement, announce: announceError, clear: clearError } = useStatusAnnouncement();

  const [prevInitialRecipe, setPrevInitialRecipe] = useState<UiRecipeDetail | null>(initialRecipe);
  if (prevInitialRecipe !== initialRecipe) {
    setPrevInitialRecipe(initialRecipe);
    setBaseline(initialDraft);
    setDraft(initialDraft);
    setExpectedVersion(initialRecipe?.version ?? 1);
    setFieldErrors({});
    setFormError(null);
    setConflict(null);
  }

  const nextRowSeqRef = useRef<number>(100);
  const pendingFocusRef = useRef<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const slugInputRef = useRef<HTMLInputElement | null>(null);
  const prepInputRef = useRef<HTMLInputElement | null>(null);
  const cookInputRef = useRef<HTMLInputElement | null>(null);
  const ingredientItemRefs = useRef<Map<string, HTMLInputElement | null>>(new Map());
  const stepTextareaRefs = useRef<Map<string, HTMLTextAreaElement | null>>(new Map());

  const refs: EditorFieldRefs = {
    titleInputRef,
    slugInputRef,
    prepInputRef,
    cookInputRef,
    ingredientItemRefs,
    stepTextareaRefs,
  };

  const draftRef = useRef<RecipeEditorDraft>(initialDraft);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  const isDirty = useMemo(() => isRecipeDraftDirty(draft, baseline), [draft, baseline]);

  const updateDraft = (
    updater: RecipeEditorDraft | ((prev: RecipeEditorDraft) => RecipeEditorDraft)
  ): void => {
    const prevDraft = draftRef.current;
    const nextDraft = typeof updater === 'function' ? updater(prevDraft) : updater;
    draftRef.current = nextDraft;
    setDraft(nextDraft);
    const prevDirty = isRecipeDraftDirty(prevDraft, baseline);
    const nextDirty = isRecipeDraftDirty(nextDraft, baseline);
    if (nextDirty !== prevDirty) {
      onDirtyChange?.(nextDirty);
      if (nextDirty) {
        announceStatus('Unsaved changes');
      } else {
        clearStatus();
      }
    }
  };

  useEffect(() => {
    if (!isDirty || typeof window === 'undefined') {
      return undefined;
    }
    const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return (): void => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [isDirty]);

  useEffect(() => {
    const targetId = pendingFocusRef.current;
    if (!targetId) {
      return;
    }
    pendingFocusRef.current = null;
    const ingInput = ingredientItemRefs.current.get(targetId);
    if (ingInput) {
      ingInput.focus();
      return;
    }
    stepTextareaRefs.current.get(targetId)?.focus();
  });

  const clearFieldError = (key: string): void => {
    setFieldErrors((prev) => {
      if (!(key in prev)) {
        return prev;
      }
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const validateSingleFieldOnBlur = (key: string, nextDraft?: RecipeEditorDraft): void => {
    const check = validateRecipeDraft(nextDraft ?? draft);
    if (check.ok) {
      clearFieldError(key);
      return;
    }
    const err = check.fieldErrors[key];
    if (err) {
      setFieldErrors((prev) => ({ ...prev, [key]: err }));
      announceError(err);
    } else {
      clearFieldError(key);
    }
  };

  const handleAddIngredient = (): void => {
    nextRowSeqRef.current += 1;
    const id = `ing_${nextRowSeqRef.current}`;
    pendingFocusRef.current = id;
    updateDraft((prev) => ({
      ...prev,
      ingredients: [...prev.ingredients, createEmptyIngredientDraft(id)],
    }));
  };

  const handleRemoveIngredient = (id: string, errKey: string): void => {
    updateDraft((prev) => {
      const next = prev.ingredients.filter((row) => row.id !== id);
      return {
        ...prev,
        ingredients:
          next.length > 0 ? next : [createEmptyIngredientDraft(`ing_${nextRowSeqRef.current + 1}`)],
      };
    });
    clearFieldError(errKey);
  };

  const handleAddStep = (): void => {
    nextRowSeqRef.current += 1;
    const id = `stp_${nextRowSeqRef.current}`;
    pendingFocusRef.current = id;
    updateDraft((prev) => ({
      ...prev,
      steps: [...prev.steps, createEmptyStepDraft(id)],
    }));
  };

  const handleRemoveStep = (id: string, errKey: string): void => {
    updateDraft((prev) => {
      const next = prev.steps.filter((row) => row.id !== id);
      return {
        ...prev,
        steps: next.length > 0 ? next : [createEmptyStepDraft(`stp_${nextRowSeqRef.current + 1}`)],
      };
    });
    clearFieldError(errKey);
  };

  const handleReloadLatestFromConflict = (): void => {
    if (!conflict) {
      return;
    }
    const latestDraft = recipeDetailToEditorDraft(conflict.server_recipe);
    setBaseline(latestDraft);
    setDraft(latestDraft);
    setExpectedVersion(conflict.server_version);
    setConflict(null);
    setFormError(null);
    setFieldErrors({});
    clearError();
    clearStatus();
    if (isDirty) {
      onDirtyChange?.(false);
    }
  };

  const handleKeepDraftOverLatest = (): void => {
    if (!conflict) {
      return;
    }
    setExpectedVersion(conflict.server_version);
    setConflict(null);
    setFormError(null);
    clearError();
  };

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (submitting) {
      return;
    }
    const validation = validateRecipeDraft(draft);
    if (!validation.ok) {
      setFieldErrors(validation.fieldErrors);
      setFormError(validation.summary);
      announceError(validation.summary);
      focusInvalidEditorField(validation.fieldErrors, draft, refs);
      return;
    }

    setSubmitting(true);
    setFormError(null);
    setFieldErrors({});
    setConflict(null);
    clearError();

    try {
      const saved =
        mode === 'create'
          ? await (onSubmitCreate
              ? onSubmitCreate(validation.payload)
              : Promise.reject(new Error('Recipe creation is unavailable in this archive.')))
          : await (onSubmitUpdate
              ? onSubmitUpdate({ ...validation.payload, expected_version: expectedVersion })
              : Promise.reject(new Error('Recipe editing is unavailable in this archive.')));
      const savedDraft = recipeDetailToEditorDraft(saved);
      setBaseline(savedDraft);
      setDraft(savedDraft);
      setExpectedVersion(saved.version);
      clearStatus();
      if (isDirty) {
        onDirtyChange?.(false);
      }
      onSaved(saved);
    } catch (err: unknown) {
      const classified = classifyRecipeSubmitError(err);
      if (classified.kind === 'conflict') {
        setConflict(classified.conflict);
        setFormError(null);
        announceError(
          'This recipe was updated by another family member. Reload the latest version or keep your draft.'
        );
      } else if (classified.kind === 'slug') {
        setFieldErrors({ slug: classified.message });
        setFormError(classified.message);
        announceError(classified.message);
        slugInputRef.current?.focus();
      } else if (classified.kind === 'fields') {
        setFieldErrors(classified.fieldErrors);
        setFormError(classified.message);
        announceError(classified.message);
      } else {
        setFormError(classified.message);
        announceError(classified.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return {
    draft,
    expectedVersion,
    fieldErrors,
    formError,
    conflict,
    submitting,
    isDirty,
    statusAnnouncement,
    errorAnnouncement,
    announceError,
    clearError,
    refs,
    setFormError,
    updateDraft,
    clearFieldError,
    validateSingleFieldOnBlur,
    handleAddIngredient,
    handleRemoveIngredient,
    handleAddStep,
    handleRemoveStep,
    handleReloadLatestFromConflict,
    handleKeepDraftOverLatest,
    handleSubmit,
  };
}
