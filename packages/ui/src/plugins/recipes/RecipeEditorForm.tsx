import type React from 'react';
import { useMemo, useState } from 'react';
import { ArchivalLightbox } from '../../components/ArchivalLightbox.js';
import { ArchivalToast } from '../../components/ArchivalPrimitives.js';
import { StatusAnnouncer } from '../../components/StatusAnnouncer.js';
import { cx } from '../../lib/cx.js';
import type { UiCreateRecipePayload, UiUpdateRecipePayload } from '../../lib/recipes/apiSchemas.js';
import type { UiRecipeDetail, UiRecipePhoto } from '../../lib/recipes/schemas.js';
import { RecipeIngredientsFieldset, RecipeStepsFieldset } from './RecipeEditorListsFieldsets.js';
import {
  RecipeDetailsFieldset,
  RecipeStoryFieldset,
  RecipeTagsFieldset,
  RecipeTimingProvenanceFieldset,
} from './RecipeEditorMetadataFieldsets.js';
import {
  RecipeEditorConflictBanner,
  RecipeEditorDiscardModal,
  RecipeEditorReferenceSidebar,
} from './RecipeEditorReferenceSidebar.js';
import recipeStyles from './Recipes.module.css';
import { buildEditorLightboxItems } from './recipeEditorHelpers.js';
import { useRecipeEditorForm } from './useRecipeEditorForm.js';

export interface RecipeEditorFormProps {
  readonly mode: 'create' | 'edit';
  readonly headingId: string;
  readonly initialRecipe?: UiRecipeDetail | null;
  readonly photos?: readonly UiRecipePhoto[];
  readonly onDirtyChange?: (dirty: boolean) => void;
  readonly onSubmitCreate?: (payload: UiCreateRecipePayload) => Promise<UiRecipeDetail>;
  readonly onSubmitUpdate?: (payload: UiUpdateRecipePayload) => Promise<UiRecipeDetail>;
  readonly onSaved: (recipe: UiRecipeDetail) => void;
  readonly onCancel: () => void;
}

const EMPTY_PHOTOS: readonly UiRecipePhoto[] = [];

export const RecipeEditorForm: React.FC<RecipeEditorFormProps> = ({
  mode,
  headingId,
  initialRecipe = null,
  photos = EMPTY_PHOTOS,
  onDirtyChange,
  onSubmitCreate,
  onSubmitUpdate,
  onSaved,
  onCancel,
}) => {
  const editor = useRecipeEditorForm({
    mode,
    initialRecipe,
    ...(onDirtyChange ? { onDirtyChange } : {}),
    ...(onSubmitCreate ? { onSubmitCreate } : {}),
    ...(onSubmitUpdate ? { onSubmitUpdate } : {}),
    onSaved,
  });

  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState<boolean>(false);
  const [selectedRefPhotoIdx, setSelectedRefPhotoIdx] = useState<number>(0);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  const lightboxItems = useMemo(
    () => buildEditorLightboxItems(photos, editor.draft.title),
    [photos, editor.draft.title]
  );

  const safeRefPhotoIdx = photos.length > 0 ? Math.min(selectedRefPhotoIdx, photos.length - 1) : 0;
  const submitLabel = editor.submitting
    ? 'Saving…'
    : mode === 'create'
      ? 'Save New Recipe'
      : `Save Changes (v${editor.expectedVersion})`;

  const handleRequestCancel = (): void => {
    if (editor.isDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    onCancel();
  };

  return (
    <>
      <div
        className={cx(
          recipeStyles,
          photos.length > 0 ? 'recipe-editor-layout recipe-editor-layout-split' : 'recipe-editor-layout'
        )}
      >
        {photos.length > 0 && (
          <RecipeEditorReferenceSidebar
            photos={photos}
            activeIndex={safeRefPhotoIdx}
            recipeTitle={editor.draft.title}
            onSelectIndex={setSelectedRefPhotoIdx}
            onOpenLightbox={setLightboxIndex}
          />
        )}

        <form
          className={cx(recipeStyles, 'recipe-editor-form')}
          aria-labelledby={headingId}
          noValidate
          onSubmit={(e) => {
            void editor.handleSubmit(e);
          }}
        >
          {editor.conflict && (
            <RecipeEditorConflictBanner
              conflict={editor.conflict}
              onReloadLatest={editor.handleReloadLatestFromConflict}
              onKeepDraft={editor.handleKeepDraftOverLatest}
            />
          )}

          {editor.formError && (
            <ArchivalToast
              tone="error"
              message={editor.formError}
              announce={false}
              onDismiss={() => {
                editor.setFormError(null);
                editor.clearError();
              }}
            />
          )}

          <RecipeDetailsFieldset
            draft={editor.draft}
            fieldErrors={editor.fieldErrors}
            titleInputRef={editor.refs.titleInputRef}
            slugInputRef={editor.refs.slugInputRef}
            onUpdateDraft={editor.updateDraft}
            onClearFieldError={editor.clearFieldError}
            onBlurValidate={editor.validateSingleFieldOnBlur}
          />

          <RecipeTimingProvenanceFieldset
            draft={editor.draft}
            initialRecipe={initialRecipe}
            fieldErrors={editor.fieldErrors}
            prepInputRef={editor.refs.prepInputRef}
            cookInputRef={editor.refs.cookInputRef}
            onUpdateDraft={editor.updateDraft}
            onClearFieldError={editor.clearFieldError}
            onBlurValidate={editor.validateSingleFieldOnBlur}
          />

          <RecipeTagsFieldset
            tags={editor.draft.tags}
            {...(editor.fieldErrors.tags ? { tagsError: editor.fieldErrors.tags } : {})}
            onUpdateDraft={editor.updateDraft}
            onClearTagsError={() => editor.clearFieldError('tags')}
            onTagError={editor.announceError}
          />

          <RecipeIngredientsFieldset
            ingredients={editor.draft.ingredients}
            fieldErrors={editor.fieldErrors}
            ingredientItemRefs={editor.refs.ingredientItemRefs}
            onUpdateDraft={editor.updateDraft}
            onClearFieldError={editor.clearFieldError}
            onBlurValidate={editor.validateSingleFieldOnBlur}
            onAddIngredient={editor.handleAddIngredient}
            onRemoveIngredient={editor.handleRemoveIngredient}
          />

          <RecipeStepsFieldset
            steps={editor.draft.steps}
            fieldErrors={editor.fieldErrors}
            stepTextareaRefs={editor.refs.stepTextareaRefs}
            onUpdateDraft={editor.updateDraft}
            onClearFieldError={editor.clearFieldError}
            onBlurValidate={editor.validateSingleFieldOnBlur}
            onAddStep={editor.handleAddStep}
            onRemoveStep={editor.handleRemoveStep}
          />

          <RecipeStoryFieldset
            storyMd={editor.draft.story_md}
            {...(editor.fieldErrors.story_md ? { storyError: editor.fieldErrors.story_md } : {})}
            onUpdateDraft={editor.updateDraft}
            onClearStoryError={() => editor.clearFieldError('story_md')}
          />

          <div className={cx(recipeStyles, 'recipe-editor-actions')}>
            <button
              type="submit"
              disabled={editor.submitting}
              className={cx(recipeStyles, 'recipe-primary-btn')}
            >
              {submitLabel}
            </button>
            <button
              type="button"
              disabled={editor.submitting}
              className={cx(recipeStyles, 'recipe-clear-btn')}
              onClick={handleRequestCancel}
            >
              Cancel
            </button>
            {editor.isDirty && (
              <span className={cx(recipeStyles, 'recipe-dirty-indicator')}>Unsaved changes</span>
            )}
          </div>
          <StatusAnnouncer message={editor.statusAnnouncement} politeness="polite" />
          <StatusAnnouncer message={editor.errorAnnouncement} politeness="assertive" />
        </form>
      </div>

      <RecipeEditorDiscardModal
        open={confirmDiscardOpen}
        onDiscard={() => {
          setConfirmDiscardOpen(false);
          onCancel();
        }}
        onClose={() => setConfirmDiscardOpen(false)}
      />

      <ArchivalLightbox
        items={lightboxItems}
        activeIndex={lightboxIndex}
        onClose={() => setLightboxIndex(null)}
        onChangeIndex={(nextIdx) => {
          setLightboxIndex(nextIdx);
          setSelectedRefPhotoIdx(nextIdx);
        }}
      />
    </>
  );
};
