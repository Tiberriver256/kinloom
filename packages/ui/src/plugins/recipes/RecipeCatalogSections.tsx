import type React from 'react';
import { useId } from 'react';
import { Link } from 'react-router-dom';
import {
  ArchivalEmptyState,
  ArchivalFilterBar,
  ArchivalTagPill,
} from '../../components/ArchivalPrimitives.js';
import { ArchivalImage } from '../../components/Atoms.js';
import { Select } from '../../components/Select.js';
import { cx } from '../../lib/cx.js';
import { normalizeCatalogSortMode, type UiCatalogSortOption } from '../../lib/recipes/catalogFilter.js';
import {
  formatRecipeCourseLabel,
  formatTotalRecipeDuration,
  formatWithNonBreakingUnits,
} from '../../lib/recipes/culinaryMath.js';
import type { UiRecipeCourse, UiRecipeSummary } from '../../lib/recipes/schemas.js';
import { RecipeStarButton } from './RecipeStarButton.js';
import recipeStyles from './Recipes.module.css';
import { CATALOG_PAGE_SIZE, parseInitialCourse } from './recipeCatalogHelpers.js';

const HeirloomIndexCardEmblem: React.FC = () => (
  <div className={cx(recipeStyles, 'recipe-card-emblem')} aria-hidden="true">
    <svg
      className={cx(recipeStyles, 'recipe-card-emblem-icon')}
      width="34"
      height="24"
      viewBox="0 0 34 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="1" y="1" width="32" height="22" rx="2.5" />
      <line x1="5" y1="6.5" x2="29" y2="6.5" />
      <line x1="5" y1="11.5" x2="29" y2="11.5" strokeOpacity="0.55" />
      <line x1="5" y1="16.5" x2="22" y2="16.5" strokeOpacity="0.55" />
    </svg>
    <span className={cx(recipeStyles, 'recipe-card-emblem-caption')}>Heirloom Card</span>
  </div>
);

interface RecipeCatalogFilterBarProps {
  readonly query: string;
  readonly course: UiRecipeCourse | '';
  readonly era: string;
  readonly tag: string;
  readonly ancestorId: string;
  readonly sort: UiCatalogSortOption;
  readonly hasActiveFilters: boolean;
  readonly secondaryFilterCount: number;
  readonly secondaryFiltersExpanded: boolean;
  readonly courseOptions: readonly UiRecipeCourse[];
  readonly eraOptions: readonly string[];
  readonly tagOptions: readonly string[];
  readonly deceasedPeople: readonly { readonly id: string; readonly full_name: string }[];
  readonly onQueryChange: (next: string) => void;
  readonly onCourseChange: (next: UiRecipeCourse | '') => void;
  readonly onEraChange: (next: string) => void;
  readonly onTagChange: (next: string) => void;
  readonly onAncestorChange: (next: string) => void;
  readonly onSortChange: (next: UiCatalogSortOption) => void;
  readonly onToggleMobileFilters: () => void;
  readonly onClearFilters: () => void;
}

export const RecipeCatalogFilterBar: React.FC<RecipeCatalogFilterBarProps> = ({
  query,
  course,
  era,
  tag,
  ancestorId,
  sort,
  hasActiveFilters,
  secondaryFilterCount,
  secondaryFiltersExpanded,
  courseOptions,
  eraOptions,
  tagOptions,
  deceasedPeople,
  onQueryChange,
  onCourseChange,
  onEraChange,
  onTagChange,
  onAncestorChange,
  onSortChange,
  onToggleMobileFilters,
  onClearFilters,
}) => {
  const searchInputId = useId();
  const courseSelectId = useId();
  const eraSelectId = useId();
  const tagSelectId = useId();
  const ancestorSelectId = useId();
  const sortSelectId = useId();

  return (
    <ArchivalFilterBar
      className={cx(recipeStyles, 'recipe-catalog-filter-bar')}
      actions={
        hasActiveFilters ? (
          <button type="button" className={cx(recipeStyles, 'recipe-clear-btn')} onClick={onClearFilters}>
            Clear filters
          </button>
        ) : undefined
      }
    >
      <div className={cx(recipeStyles, 'recipe-filter-search-row')}>
        <div className={cx(recipeStyles, 'recipe-filter-field recipe-filter-field-search')}>
          <label
            htmlFor={searchInputId}
            className={cx(recipeStyles, 'recipe-filter-label recipe-search-label-mobile-sr')}
          >
            Search
          </label>
          <input
            id={searchInputId}
            type="search"
            className={cx(recipeStyles, 'recipe-filter-input')}
            placeholder="Title, era, provenance, or tag…"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
          />
        </div>

        <button
          type="button"
          aria-expanded={secondaryFiltersExpanded}
          className={cx(recipeStyles, 'recipe-clear-btn recipe-mobile-filter-toggle')}
          onClick={onToggleMobileFilters}
        >
          {secondaryFilterCount > 0 ? `Filters (${secondaryFilterCount})` : 'Filters'}
        </button>
      </div>

      <div
        className={cx(
          recipeStyles,
          secondaryFiltersExpanded
            ? 'recipe-secondary-filters recipe-secondary-filters-open'
            : 'recipe-secondary-filters'
        )}
      >
        <div className={cx(recipeStyles, 'recipe-filter-field')}>
          <label htmlFor={courseSelectId} className={cx(recipeStyles, 'recipe-filter-label')}>
            Course
          </label>
          <Select
            variant="compact"
            id={courseSelectId}
            className={cx(recipeStyles, 'recipe-filter-select')}
            value={course}
            onChange={(e) => onCourseChange(parseInitialCourse(e.target.value))}
          >
            <option value="">All courses</option>
            {courseOptions.map((c) => (
              <option key={c} value={c}>
                {formatRecipeCourseLabel(c)}
              </option>
            ))}
          </Select>
        </div>

        {eraOptions.length > 0 && (
          <div className={cx(recipeStyles, 'recipe-filter-field')}>
            <label htmlFor={eraSelectId} className={cx(recipeStyles, 'recipe-filter-label')}>
              Era
            </label>
            <Select
              variant="compact"
              id={eraSelectId}
              className={cx(recipeStyles, 'recipe-filter-select')}
              value={era}
              onChange={(e) => onEraChange(e.target.value)}
            >
              <option value="">All eras</option>
              {eraOptions.map((itemEra) => (
                <option key={itemEra} value={itemEra}>
                  {itemEra}
                </option>
              ))}
            </Select>
          </div>
        )}

        {tagOptions.length > 0 && (
          <div className={cx(recipeStyles, 'recipe-filter-field')}>
            <label htmlFor={tagSelectId} className={cx(recipeStyles, 'recipe-filter-label')}>
              Tag
            </label>
            <Select
              variant="compact"
              id={tagSelectId}
              className={cx(recipeStyles, 'recipe-filter-select')}
              value={tag}
              onChange={(e) => onTagChange(e.target.value)}
            >
              <option value="">All tags</option>
              {tagOptions.map((t) => (
                <option key={t} value={t}>
                  #{t}
                </option>
              ))}
            </Select>
          </div>
        )}

        {deceasedPeople.length > 0 && (
          <div className={cx(recipeStyles, 'recipe-filter-field')}>
            <label htmlFor={ancestorSelectId} className={cx(recipeStyles, 'recipe-filter-label')}>
              Ancestor
            </label>
            <Select
              variant="compact"
              id={ancestorSelectId}
              className={cx(recipeStyles, 'recipe-filter-select')}
              value={ancestorId}
              onChange={(e) => onAncestorChange(e.target.value)}
            >
              <option value="">All ancestors</option>
              {deceasedPeople.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.full_name}
                </option>
              ))}
            </Select>
          </div>
        )}

        <div className={cx(recipeStyles, 'recipe-filter-field')}>
          <label htmlFor={sortSelectId} className={cx(recipeStyles, 'recipe-filter-label')}>
            Sort by
          </label>
          <Select
            variant="compact"
            id={sortSelectId}
            className={cx(recipeStyles, 'recipe-filter-select')}
            value={sort}
            onChange={(e) => onSortChange(normalizeCatalogSortMode(e.target.value))}
          >
            <option value="most_starred">Most Starred</option>
            <option value="newest">Newest</option>
            <option value="alpha">Alphabetical</option>
          </Select>
        </div>
      </div>
    </ArchivalFilterBar>
  );
};

interface RecipeCatalogEmptyStateProps {
  readonly activeTab: 'all' | 'favorites';
  readonly hasActiveFilters: boolean;
  readonly canCreate: boolean;
  readonly canPromptSignIn: boolean;
  readonly basePath: string;
  readonly onClearFilters: () => void;
  readonly onOpenSignIn: () => void;
}

export const RecipeCatalogEmptyState: React.FC<RecipeCatalogEmptyStateProps> = ({
  activeTab,
  hasActiveFilters,
  canCreate,
  canPromptSignIn,
  basePath,
  onClearFilters,
  onOpenSignIn,
}) => {
  const title = hasActiveFilters
    ? activeTab === 'favorites'
      ? 'No favorite recipes match the active filters'
      : 'No recipes match the active filters'
    : activeTab === 'favorites'
      ? 'No favorite recipes yet'
      : 'No family recipes yet';
  const description = hasActiveFilters
    ? 'Clear a filter or broaden your search term.'
    : activeTab === 'favorites'
      ? 'Star recipes you want to keep close at hand and they will appear in this collection.'
      : 'Once family members transcribe heirloom cards, they will appear in this recipe box.';

  let action: React.ReactNode;
  if (hasActiveFilters) {
    action = (
      <button type="button" className={cx(recipeStyles, 'recipe-clear-btn')} onClick={onClearFilters}>
        Clear filters
      </button>
    );
  } else if (canCreate && activeTab === 'all') {
    action = (
      <Link to={`${basePath}/new`} className={cx(recipeStyles, 'recipe-primary-btn')}>
        + Add Recipe
      </Link>
    );
  } else if (canPromptSignIn && activeTab === 'all') {
    action = (
      <button type="button" className={cx(recipeStyles, 'recipe-primary-btn')} onClick={onOpenSignIn}>
        Sign in to contribute
      </button>
    );
  }

  return <ArchivalEmptyState title={title} description={description} action={action} />;
};

interface RecipeCatalogCardProps {
  readonly recipe: UiRecipeSummary;
  readonly basePath: string;
  readonly activeTag: string;
  readonly canStar: boolean;
  readonly starPending: boolean;
  readonly onSelectTag: (tag: string) => void;
  readonly onToggleStar: (recipe: UiRecipeSummary) => void;
}

export const RecipeCatalogCard: React.FC<RecipeCatalogCardProps> = ({
  recipe,
  basePath,
  activeTag,
  canStar,
  starPending,
  onSelectTag,
  onToggleStar,
}) => {
  const totalTime = formatWithNonBreakingUnits(
    formatTotalRecipeDuration(recipe.prep_minutes, recipe.cook_minutes)
  );
  const servingsDisplay = formatWithNonBreakingUnits(recipe.servings);
  const recipeHref = `${basePath}/${encodeURIComponent(recipe.slug)}`;
  const metaFooter = [totalTime, servingsDisplay].filter(Boolean).join(' · ') || 'Heirloom card';

  return (
    <article className={cx(recipeStyles, 'recipe-card')}>
      <Link
        to={recipeHref}
        aria-label={`View ${recipe.title}`}
        className={cx(recipeStyles, 'recipe-card-media')}
      >
        <ArchivalImage
          src={recipe.cover_photo_url}
          alt={`Recipe card for ${recipe.title}`}
          loading="lazy"
          frameStyle={{ width: '100%', height: '100%' }}
          className={cx(recipeStyles, 'recipe-card-img')}
          fallback={<HeirloomIndexCardEmblem />}
        />
      </Link>

      <div className={cx(recipeStyles, 'recipe-card-body')}>
        <div className={cx(recipeStyles, 'recipe-card-top')}>
          <span className={cx(recipeStyles, 'recipe-course-badge')}>
            {formatRecipeCourseLabel(recipe.course)}
          </span>
          {recipe.source_era && (
            <span className={cx(recipeStyles, 'recipe-era-label')}>{recipe.source_era}</span>
          )}
        </div>

        <h2 className={cx(recipeStyles, 'recipe-card-title')}>
          <Link to={recipeHref} className={cx(recipeStyles, 'recipe-card-title-link')}>
            {recipe.title}
          </Link>
        </h2>

        {recipe.summary && <p className={cx(recipeStyles, 'recipe-card-summary')}>{recipe.summary}</p>}

        {recipe.attributed_person && (
          <Link
            to={`/person/${encodeURIComponent(recipe.attributed_person.slug)}`}
            className={cx(recipeStyles, 'recipe-ancestor-chip')}
          >
            From {recipe.attributed_person.full_name}
          </Link>
        )}

        {recipe.tags.length > 0 && (
          <div className={cx(recipeStyles, 'recipe-card-tags')}>
            {recipe.tags.slice(0, 4).map((t) => (
              <ArchivalTagPill
                key={t}
                label={`#${t}`}
                active={activeTag === t}
                onClick={() => onSelectTag(activeTag === t ? '' : t)}
              />
            ))}
          </div>
        )}

        <div className={cx(recipeStyles, 'recipe-card-footer')}>
          <span>{metaFooter}</span>
          <span className={cx(recipeStyles, 'recipe-card-stats')}>
            <RecipeStarButton
              recipeTitle={recipe.title}
              starCount={recipe.star_count}
              starred={recipe.viewer_has_starred}
              canStar={canStar}
              pending={starPending}
              variant="card"
              onToggle={() => onToggleStar(recipe)}
            />
            <span>{`${recipe.comment_count}\u00A0${recipe.comment_count === 1 ? 'comment' : 'comments'}`}</span>
          </span>
        </div>
      </div>
    </article>
  );
};

export const RecipeCatalogPagination: React.FC<{
  readonly offset: number;
  readonly count: number;
  readonly total: number;
  readonly hasPrevious: boolean;
  readonly hasNext: boolean;
  readonly onPrevious: () => void;
  readonly onNext: () => void;
}> = ({ offset, count, total, hasPrevious, hasNext, onPrevious, onNext }) => (
  <nav className={cx(recipeStyles, 'recipe-pagination')} aria-label="Recipe pagination">
    <span>
      Showing {offset + 1}–{offset + count} of {total}
    </span>
    <div className={cx(recipeStyles, 'recipe-pagination-actions')}>
      <button
        type="button"
        disabled={!hasPrevious}
        className={cx(recipeStyles, 'recipe-clear-btn')}
        onClick={onPrevious}
      >
        Previous
      </button>
      <button
        type="button"
        disabled={!hasNext}
        className={cx(recipeStyles, 'recipe-clear-btn')}
        onClick={onNext}
      >
        Next
      </button>
    </div>
  </nav>
);

export { CATALOG_PAGE_SIZE };
