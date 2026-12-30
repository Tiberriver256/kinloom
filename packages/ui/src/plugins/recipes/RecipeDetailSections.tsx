import type React from 'react';
import { Link } from 'react-router-dom';
import { ArchivalModal } from '../../components/ArchivalPrimitives.js';
import { cx } from '../../lib/cx.js';
import type { UiRecipeDetailResponse } from '../../lib/recipes/apiSchemas.js';
import {
  formatRecipeCourseLabel,
  formatRecipeDuration,
  formatTotalRecipeDuration,
  formatWithNonBreakingUnits,
  groupRecipeIngredients,
  RECIPE_SCALE_FACTORS,
  type RecipeScaleFactor,
  scaleRecipeIngredient,
} from '../../lib/recipes/culinaryMath.js';
import { formatCulinaryIngredientParts, formatCulinaryServingsLabel } from './culinaryFormat.js';
import recipeStyles from './Recipes.module.css';

const SCALE_LABELS: Readonly<Record<RecipeScaleFactor, string>> = {
  0.5: '½×',
  1: '1×',
  2: '2×',
  3: '3×',
};

interface RecipeDetailHeaderProps {
  readonly recipe: UiRecipeDetailResponse['recipe'];
  readonly resolvedAncestor: {
    readonly id: string;
    readonly slug: string;
    readonly full_name: string;
  } | null;
  readonly scaleFactor: RecipeScaleFactor;
}

export const RecipeDetailHeader: React.FC<RecipeDetailHeaderProps> = ({
  recipe,
  resolvedAncestor,
  scaleFactor,
}) => {
  const totalTimeFormatted = formatTotalRecipeDuration(recipe.prep_minutes, recipe.cook_minutes);
  const hasCulinaryMeta = Boolean(
    recipe.prep_minutes !== null ||
      recipe.cook_minutes !== null ||
      totalTimeFormatted ||
      recipe.servings.trim().length > 0
  );

  return (
    <>
      <header className={cx(recipeStyles, 'recipe-detail-header')}>
        <div className={cx(recipeStyles, 'recipe-detail-kicker')}>
          <span className={cx(recipeStyles, 'recipe-course-badge')}>
            {formatRecipeCourseLabel(recipe.course)}
          </span>
          {recipe.source_era && (
            <span className={cx(recipeStyles, 'recipe-era-label')}>{recipe.source_era}</span>
          )}
          {resolvedAncestor && (
            <Link
              to={`/person/${encodeURIComponent(resolvedAncestor.slug)}`}
              className={cx(recipeStyles, 'recipe-ancestor-chip')}
            >
              Attributed to {resolvedAncestor.full_name}
            </Link>
          )}
        </div>

        <h1 className={cx(recipeStyles, 'recipe-detail-title')}>{recipe.title}</h1>

        {recipe.summary && <p className={cx(recipeStyles, 'recipe-detail-summary')}>{recipe.summary}</p>}

        {recipe.provenance_note && (
          <p className={cx(recipeStyles, 'recipe-provenance-box')}>
            <strong>Provenance:</strong> {recipe.provenance_note}
          </p>
        )}
      </header>

      {hasCulinaryMeta && (
        <div className={cx(recipeStyles, 'recipe-meta-strip')}>
          {recipe.prep_minutes !== null && (
            <div className={cx(recipeStyles, 'recipe-meta-cell')}>
              <span className={cx(recipeStyles, 'recipe-meta-label')}>Prep</span>
              <span className={cx(recipeStyles, 'recipe-meta-value')}>
                {formatWithNonBreakingUnits(formatRecipeDuration(recipe.prep_minutes))}
              </span>
            </div>
          )}
          {recipe.cook_minutes !== null && (
            <div className={cx(recipeStyles, 'recipe-meta-cell')}>
              <span className={cx(recipeStyles, 'recipe-meta-label')}>Cook</span>
              <span className={cx(recipeStyles, 'recipe-meta-value')}>
                {formatWithNonBreakingUnits(formatRecipeDuration(recipe.cook_minutes))}
              </span>
            </div>
          )}
          {totalTimeFormatted && (
            <div className={cx(recipeStyles, 'recipe-meta-cell')}>
              <span className={cx(recipeStyles, 'recipe-meta-label')}>Total Time</span>
              <span className={cx(recipeStyles, 'recipe-meta-value')}>
                {formatWithNonBreakingUnits(totalTimeFormatted)}
              </span>
            </div>
          )}
          {recipe.servings && (
            <div className={cx(recipeStyles, 'recipe-meta-cell')}>
              <span className={cx(recipeStyles, 'recipe-meta-label')}>Yield</span>
              <span className={cx(recipeStyles, 'recipe-meta-value')}>
                {formatCulinaryServingsLabel(recipe.servings, scaleFactor)}
              </span>
            </div>
          )}
        </div>
      )}
    </>
  );
};

interface RecipeIngredientsAndStepsProps {
  readonly recipe: UiRecipeDetailResponse['recipe'];
  readonly scaleFactor: RecipeScaleFactor;
  readonly checkedIds: ReadonlySet<string>;
  readonly onSelectScale: (factor: RecipeScaleFactor) => void;
  readonly onToggleIngredient: (id: string) => void;
}

export const RecipeIngredientsAndSteps: React.FC<RecipeIngredientsAndStepsProps> = ({
  recipe,
  scaleFactor,
  checkedIds,
  onSelectScale,
  onToggleIngredient,
}) => {
  const ingredientGroups = groupRecipeIngredients(recipe.ingredients);

  return (
    <div className={cx(recipeStyles, 'recipe-detail-columns')}>
      <section aria-labelledby="recipe-ingredients-heading">
        <div className={cx(recipeStyles, 'recipe-ingredients-heading-row')}>
          <h2 id="recipe-ingredients-heading" className={cx(recipeStyles, 'recipe-section-heading')}>
            Ingredients
          </h2>
          {ingredientGroups.length > 0 && (
            <div
              className={cx(recipeStyles, 'recipe-scale-bar recipe-print-hide')}
              role="group"
              aria-label="Scale recipe batch size"
            >
              {RECIPE_SCALE_FACTORS.map((factor) => {
                const active = scaleFactor === factor;
                return (
                  <button
                    key={factor}
                    type="button"
                    aria-pressed={active}
                    aria-label={`Scale ingredients ${SCALE_LABELS[factor]}`}
                    className={cx(
                      recipeStyles,
                      active ? 'recipe-scale-btn recipe-scale-btn-active' : 'recipe-scale-btn'
                    )}
                    onClick={() => onSelectScale(factor)}
                  >
                    {SCALE_LABELS[factor]}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        {ingredientGroups.length === 0 ? (
          <p className={cx(recipeStyles, 'recipe-era-label')}>No structured ingredients recorded yet.</p>
        ) : (
          ingredientGroups.map((group) => (
            <div key={group.group || 'default'} className={cx(recipeStyles, 'recipe-ingredient-group')}>
              {group.group && (
                <h3 className={cx(recipeStyles, 'recipe-ingredient-group-title')}>{group.group}</h3>
              )}
              <div className={cx(recipeStyles, 'recipe-checklist')}>
                {group.items.map((ing) => {
                  const checked = checkedIds.has(ing.id);
                  const scaled = scaleRecipeIngredient(ing, scaleFactor);
                  const parts = formatCulinaryIngredientParts(scaled);
                  return (
                    <label key={ing.id} className={cx(recipeStyles, 'recipe-checklist-item')}>
                      <input
                        type="checkbox"
                        className={cx(recipeStyles, 'recipe-checklist-input')}
                        checked={checked}
                        onChange={() => onToggleIngredient(ing.id)}
                      />
                      <span className={checked ? cx(recipeStyles, 'recipe-checklist-text-done') : undefined}>
                        {parts.measure ? (
                          <>
                            <span className={cx(recipeStyles, 'recipe-measure')}>{parts.measure}</span>{' '}
                            {parts.rest}
                          </>
                        ) : (
                          parts.rest
                        )}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </section>

      <section aria-labelledby="recipe-steps-heading">
        <h2 id="recipe-steps-heading" className={cx(recipeStyles, 'recipe-section-heading')}>
          Preparation Steps
        </h2>
        {recipe.steps.length === 0 ? (
          <p className={cx(recipeStyles, 'recipe-era-label')}>No preparation steps recorded yet.</p>
        ) : (
          <ol className={cx(recipeStyles, 'recipe-steps-list')}>
            {recipe.steps.map((step, index) => (
              <li key={step.id} className={cx(recipeStyles, 'recipe-step-item')}>
                <span className={cx(recipeStyles, 'recipe-step-number')} aria-hidden="true">
                  {index + 1}
                </span>
                <div>
                  <p className={cx(recipeStyles, 'recipe-step-instruction')}>{step.instruction}</p>
                  {step.note && <p className={cx(recipeStyles, 'recipe-step-note')}>{step.note}</p>}
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
};

export const RecipeDeleteConfirmModal: React.FC<{
  readonly open: boolean;
  readonly recipeTitle: string;
  readonly deleting: boolean;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}> = ({ open, recipeTitle, deleting, onConfirm, onClose }) => (
  <ArchivalModal open={open} title="Delete this recipe?" onClose={onClose}>
    <p className={cx(recipeStyles, 'recipe-detail-summary')}>
      Delete <strong>{recipeTitle}</strong> from the Family Recipe Box? Its page, tags, photos, and discussion
      will stop working, and it cannot be restored from the archive interface.
    </p>
    <div className={cx(recipeStyles, 'recipe-conflict-actions')}>
      <button
        type="button"
        disabled={deleting}
        className={cx(recipeStyles, 'recipe-photo-mini-btn recipe-photo-mini-btn-danger')}
        onClick={onConfirm}
      >
        {deleting ? 'Deleting…' : 'Delete Recipe'}
      </button>
      <button
        type="button"
        disabled={deleting}
        className={cx(recipeStyles, 'recipe-clear-btn')}
        onClick={onClose}
      >
        Cancel
      </button>
    </div>
  </ArchivalModal>
);
