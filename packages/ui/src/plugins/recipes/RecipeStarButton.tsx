import type React from 'react';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import { cx } from '../../lib/cx.js';
import recipeStyles from './Recipes.module.css';

export interface RecipeStarButtonProps {
  readonly recipeTitle: string;
  readonly starCount: number;
  readonly starred: boolean;
  readonly canStar: boolean;
  readonly pending?: boolean;
  readonly variant?: 'card' | 'detail';
  readonly onToggle?: () => void;
}

function buildStarPresentation(
  recipeTitle: string,
  starCount: number,
  starred: boolean,
  variant: 'card' | 'detail'
) {
  const unit = starCount === 1 ? 'star' : 'stars';
  const ariaCountText = `${starCount} ${unit}`;
  const displayCountText = `${starCount}\u00A0${unit}`;
  const badgeClass =
    variant === 'detail' ? 'recipe-star-badge recipe-star-badge-detail' : 'recipe-star-badge';
  const buttonClasses = ['recipe-star-btn'];
  if (variant === 'detail') {
    buttonClasses.push('recipe-star-btn-detail');
  }
  if (starred) {
    buttonClasses.push('recipe-star-btn-active');
  }
  const detailLabel = starred ? 'Starred' : 'Star';
  const ariaLabel = buildAccessibleName(
    [detailLabel, starCount],
    `${starred ? 'remove star from' : 'star'} recipe ${recipeTitle} (${ariaCountText})`
  );

  return {
    displayCountText,
    badgeClass,
    buttonClass: buttonClasses.join(' '),
    ariaLabel,
    detailLabel,
  };
}

const StarGlyph: React.FC<{ readonly filled: boolean }> = ({ filled }) => (
  <svg
    width="15"
    height="15"
    viewBox="0 0 20 20"
    fill={filled ? 'currentColor' : 'none'}
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    className={cx(recipeStyles, 'recipe-star-icon')}
  >
    <path d="M10 2.3l2.36 4.78 5.28.77-3.82 3.72.9 5.26L10 14.34l-4.72 2.49.9-5.26-3.82-3.72 5.28-.77L10 2.3Z" />
  </svg>
);

export const RecipeStarButton: React.FC<RecipeStarButtonProps> = ({
  recipeTitle,
  starCount,
  starred,
  canStar,
  pending = false,
  variant = 'card',
  onToggle,
}) => {
  const view = buildStarPresentation(recipeTitle, starCount, starred, variant);

  if (!canStar || !onToggle) {
    return (
      <span className={cx(recipeStyles, view.badgeClass)}>
        <StarGlyph filled={starred} />
        <span className={cx(recipeStyles, 'recipe-star-count')}>{view.displayCountText}</span>
      </span>
    );
  }

  return (
    <button
      type="button"
      aria-pressed={starred}
      aria-label={view.ariaLabel}
      aria-busy={pending || undefined}
      aria-disabled={pending || undefined}
      className={cx(recipeStyles, view.buttonClass)}
      onClick={() => {
        if (!pending) {
          onToggle();
        }
      }}
    >
      <StarGlyph filled={starred} />
      {variant === 'detail' && <span>{view.detailLabel}</span>}
      <span className={cx(recipeStyles, 'recipe-star-count')}>{starCount}</span>
    </button>
  );
};
