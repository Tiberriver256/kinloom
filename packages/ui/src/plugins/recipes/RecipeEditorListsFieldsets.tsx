import type React from 'react';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import { cx } from '../../lib/cx.js';
import {
  moveDraftListItem,
  type RecipeEditorDraft,
  type RecipeFieldErrors,
} from '../../lib/recipes/editorDraft.js';
import recipeStyles from './Recipes.module.css';

type DraftUpdater = (updater: (prev: RecipeEditorDraft) => RecipeEditorDraft) => void;

interface RecipeIngredientsFieldsetProps {
  readonly ingredients: RecipeEditorDraft['ingredients'];
  readonly fieldErrors: Readonly<RecipeFieldErrors>;
  readonly ingredientItemRefs: React.RefObject<Map<string, HTMLInputElement | null>>;
  readonly onUpdateDraft: DraftUpdater;
  readonly onClearFieldError: (key: string) => void;
  readonly onBlurValidate: (key: string) => void;
  readonly onAddIngredient: () => void;
  readonly onRemoveIngredient: (id: string, errKey: string) => void;
}

export const RecipeIngredientsFieldset: React.FC<RecipeIngredientsFieldsetProps> = ({
  ingredients,
  fieldErrors,
  ingredientItemRefs,
  onUpdateDraft,
  onClearFieldError,
  onBlurValidate,
  onAddIngredient,
  onRemoveIngredient,
}) => {
  const updateRow = (id: string, patch: Partial<RecipeEditorDraft['ingredients'][number]>): void => {
    onUpdateDraft((prev) => ({
      ...prev,
      ingredients: prev.ingredients.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    }));
  };

  return (
    <fieldset className={cx(recipeStyles, 'recipe-editor-fieldset')}>
      <legend className={cx(recipeStyles, 'recipe-editor-legend')}>Ingredients</legend>
      <div className={cx(recipeStyles, 'recipe-editor-rows')}>
        {ingredients.map((ing, idx) => {
          const errKey = `ingredients.${idx}.item`;
          const rowError = fieldErrors[errKey];
          return (
            <div key={ing.id} className={cx(recipeStyles, 'recipe-editor-row-card')}>
              <div className={cx(recipeStyles, 'recipe-editor-row-header')}>
                <span className={cx(recipeStyles, 'recipe-filter-label')}>Ingredient {idx + 1}</span>
                <div className={cx(recipeStyles, 'recipe-photo-action-row')}>
                  <button
                    type="button"
                    disabled={idx === 0}
                    aria-label={buildAccessibleName('Move Up', `ingredient ${idx + 1}`)}
                    className={cx(recipeStyles, 'recipe-photo-mini-btn')}
                    onClick={() =>
                      onUpdateDraft((prev) => ({
                        ...prev,
                        ingredients: moveDraftListItem(prev.ingredients, idx, -1),
                      }))
                    }
                  >
                    Move Up
                  </button>
                  <button
                    type="button"
                    disabled={idx === ingredients.length - 1}
                    aria-label={buildAccessibleName('Move Down', `ingredient ${idx + 1}`)}
                    className={cx(recipeStyles, 'recipe-photo-mini-btn')}
                    onClick={() =>
                      onUpdateDraft((prev) => ({
                        ...prev,
                        ingredients: moveDraftListItem(prev.ingredients, idx, 1),
                      }))
                    }
                  >
                    Move Down
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ingredient ${idx + 1}`}
                    className={cx(recipeStyles, 'recipe-photo-mini-btn recipe-photo-mini-btn-danger')}
                    onClick={() => onRemoveIngredient(ing.id, errKey)}
                  >
                    Remove
                  </button>
                </div>
              </div>

              <div className={cx(recipeStyles, 'recipe-ingredient-grid')}>
                <div className={cx(recipeStyles, 'recipe-editor-field')}>
                  <label htmlFor={`${ing.id}-qty`} className={cx(recipeStyles, 'recipe-filter-label')}>
                    Amount
                  </label>
                  <input
                    id={`${ing.id}-qty`}
                    type="text"
                    maxLength={40}
                    value={ing.quantity}
                    placeholder="2"
                    className={cx(recipeStyles, 'recipe-filter-input')}
                    onChange={(e) => updateRow(ing.id, { quantity: e.target.value })}
                  />
                </div>

                <div className={cx(recipeStyles, 'recipe-editor-field')}>
                  <label htmlFor={`${ing.id}-unit`} className={cx(recipeStyles, 'recipe-filter-label')}>
                    Unit
                  </label>
                  <input
                    id={`${ing.id}-unit`}
                    type="text"
                    maxLength={40}
                    value={ing.unit}
                    placeholder="cups"
                    className={cx(recipeStyles, 'recipe-filter-input')}
                    onChange={(e) => updateRow(ing.id, { unit: e.target.value })}
                  />
                </div>

                <div className={cx(recipeStyles, 'recipe-editor-field recipe-ingredient-item-col')}>
                  <label htmlFor={`${ing.id}-item`} className={cx(recipeStyles, 'recipe-filter-label')}>
                    Ingredient
                  </label>
                  <input
                    ref={(el) => {
                      ingredientItemRefs.current.set(ing.id, el);
                    }}
                    id={`${ing.id}-item`}
                    type="text"
                    maxLength={160}
                    value={ing.item}
                    aria-invalid={rowError ? 'true' : 'false'}
                    aria-describedby={rowError ? `${ing.id}-item-error` : undefined}
                    placeholder="rolled oats"
                    className={cx(recipeStyles, 'recipe-filter-input')}
                    onChange={(e) => {
                      updateRow(ing.id, { item: e.target.value });
                      onClearFieldError(errKey);
                    }}
                    onBlur={() => onBlurValidate(errKey)}
                  />
                </div>

                <div className={cx(recipeStyles, 'recipe-editor-field')}>
                  <label htmlFor={`${ing.id}-note`} className={cx(recipeStyles, 'recipe-filter-label')}>
                    Prep Note
                  </label>
                  <input
                    id={`${ing.id}-note`}
                    type="text"
                    maxLength={160}
                    value={ing.note}
                    placeholder="sifted"
                    className={cx(recipeStyles, 'recipe-filter-input')}
                    onChange={(e) => updateRow(ing.id, { note: e.target.value })}
                  />
                </div>

                <div className={cx(recipeStyles, 'recipe-editor-field')}>
                  <label htmlFor={`${ing.id}-group`} className={cx(recipeStyles, 'recipe-filter-label')}>
                    Group
                  </label>
                  <input
                    id={`${ing.id}-group`}
                    type="text"
                    maxLength={80}
                    value={ing.group}
                    placeholder="Dry / Glaze"
                    className={cx(recipeStyles, 'recipe-filter-input')}
                    onChange={(e) => updateRow(ing.id, { group: e.target.value })}
                  />
                </div>
              </div>

              {rowError && (
                <p id={`${ing.id}-item-error`} className={cx(recipeStyles, 'recipe-field-error')}>
                  Error: {rowError}
                </p>
              )}
            </div>
          );
        })}
      </div>

      <button type="button" className={cx(recipeStyles, 'recipe-clear-btn')} onClick={onAddIngredient}>
        + Add Ingredient
      </button>
    </fieldset>
  );
};

interface RecipeStepsFieldsetProps {
  readonly steps: RecipeEditorDraft['steps'];
  readonly fieldErrors: Readonly<RecipeFieldErrors>;
  readonly stepTextareaRefs: React.RefObject<Map<string, HTMLTextAreaElement | null>>;
  readonly onUpdateDraft: DraftUpdater;
  readonly onClearFieldError: (key: string) => void;
  readonly onBlurValidate: (key: string) => void;
  readonly onAddStep: () => void;
  readonly onRemoveStep: (id: string, errKey: string) => void;
}

export const RecipeStepsFieldset: React.FC<RecipeStepsFieldsetProps> = ({
  steps,
  fieldErrors,
  stepTextareaRefs,
  onUpdateDraft,
  onClearFieldError,
  onBlurValidate,
  onAddStep,
  onRemoveStep,
}) => {
  const updateRow = (id: string, patch: Partial<RecipeEditorDraft['steps'][number]>): void => {
    onUpdateDraft((prev) => ({
      ...prev,
      steps: prev.steps.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    }));
  };

  return (
    <fieldset className={cx(recipeStyles, 'recipe-editor-fieldset')}>
      <legend className={cx(recipeStyles, 'recipe-editor-legend')}>Preparation Steps</legend>
      <div className={cx(recipeStyles, 'recipe-editor-rows')}>
        {steps.map((step, idx) => {
          const errKey = `steps.${idx}.instruction`;
          const rowError = fieldErrors[errKey];
          return (
            <div key={step.id} className={cx(recipeStyles, 'recipe-editor-row-card')}>
              <div className={cx(recipeStyles, 'recipe-editor-row-header')}>
                <span className={cx(recipeStyles, 'recipe-filter-label')}>Step {idx + 1}</span>
                <div className={cx(recipeStyles, 'recipe-photo-action-row')}>
                  <button
                    type="button"
                    disabled={idx === 0}
                    aria-label={buildAccessibleName('Move Up', `step ${idx + 1}`)}
                    className={cx(recipeStyles, 'recipe-photo-mini-btn')}
                    onClick={() =>
                      onUpdateDraft((prev) => ({
                        ...prev,
                        steps: moveDraftListItem(prev.steps, idx, -1),
                      }))
                    }
                  >
                    Move Up
                  </button>
                  <button
                    type="button"
                    disabled={idx === steps.length - 1}
                    aria-label={buildAccessibleName('Move Down', `step ${idx + 1}`)}
                    className={cx(recipeStyles, 'recipe-photo-mini-btn')}
                    onClick={() =>
                      onUpdateDraft((prev) => ({
                        ...prev,
                        steps: moveDraftListItem(prev.steps, idx, 1),
                      }))
                    }
                  >
                    Move Down
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove step ${idx + 1}`}
                    className={cx(recipeStyles, 'recipe-photo-mini-btn recipe-photo-mini-btn-danger')}
                    onClick={() => onRemoveStep(step.id, errKey)}
                  >
                    Remove
                  </button>
                </div>
              </div>

              <div className={cx(recipeStyles, 'recipe-editor-field')}>
                <label htmlFor={`${step.id}-inst`} className={cx(recipeStyles, 'recipe-filter-label')}>
                  Directions
                </label>
                <textarea
                  ref={(el) => {
                    stepTextareaRefs.current.set(step.id, el);
                  }}
                  id={`${step.id}-inst`}
                  rows={2}
                  maxLength={1200}
                  value={step.instruction}
                  aria-invalid={rowError ? 'true' : 'false'}
                  aria-describedby={rowError ? `${step.id}-inst-error` : undefined}
                  placeholder="Describe this preparation step…"
                  className={cx(recipeStyles, 'recipe-editor-textarea')}
                  onChange={(e) => {
                    updateRow(step.id, { instruction: e.target.value });
                    onClearFieldError(errKey);
                  }}
                  onBlur={() => onBlurValidate(errKey)}
                />
                {rowError && (
                  <p id={`${step.id}-inst-error`} className={cx(recipeStyles, 'recipe-field-error')}>
                    Error: {rowError}
                  </p>
                )}
              </div>

              <div className={cx(recipeStyles, 'recipe-editor-field')}>
                <label htmlFor={`${step.id}-note`} className={cx(recipeStyles, 'recipe-filter-label')}>
                  Tip / Margin Note (Optional)
                </label>
                <input
                  id={`${step.id}-note`}
                  type="text"
                  maxLength={300}
                  value={step.note}
                  placeholder="e.g., Use the middle rack"
                  className={cx(recipeStyles, 'recipe-filter-input')}
                  onChange={(e) => updateRow(step.id, { note: e.target.value })}
                />
              </div>
            </div>
          );
        })}
      </div>

      <button type="button" className={cx(recipeStyles, 'recipe-clear-btn')} onClick={onAddStep}>
        + Add Step
      </button>
    </fieldset>
  );
};
