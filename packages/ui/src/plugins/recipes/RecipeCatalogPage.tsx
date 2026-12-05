import type React from 'react';
import { Suspense, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArchivalBanner, ArchivalPageShell } from '../../components/ArchivalLayout.js';
import {
  ArchivalCardGrid,
  ArchivalEmptyState,
  ArchivalTabs,
  ArchivalTagPill,
  ArchivalToast,
} from '../../components/ArchivalPrimitives.js';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import { KinloomFooter } from '../../components/KinloomFooter.js';
import { lazyImport } from '../../components/lazyImport.js';
import { cx } from '../../lib/cx.js';
import {
  CATALOG_PAGE_SIZE,
  RecipeCatalogCard,
  RecipeCatalogEmptyState,
  RecipeCatalogFilterBar,
  RecipeCatalogPagination,
} from './RecipeCatalogSections.js';
import recipeStyles from './Recipes.module.css';
import { useRecipeCatalog } from './useRecipeCatalog.js';

const LazySignInModal = lazyImport(async () => {
  const module = await import('../../components/wiki/SignInModal.js');
  return { default: module.SignInModal };
});

export interface RecipeCatalogPageProps {
  readonly initialTab?: 'all' | 'favorites';
}

const RecipeCatalogBody: React.FC<{
  readonly cat: ReturnType<typeof useRecipeCatalog>;
  readonly onTagSelect: (nextTag: string) => void;
  readonly onOpenSignIn: () => void;
}> = ({ cat, onTagSelect, onOpenSignIn }) => {
  if (cat.loading) {
    return (
      <output aria-live="polite" className={cx(recipeStyles, 'recipe-banner-meta')}>
        Loading family recipes…
      </output>
    );
  }
  if (cat.disabledOnServer) {
    return (
      <ArchivalEmptyState
        title="Family Recipe Box is not enabled on this server"
        description="An archive administrator can enable the opt-in recipes plugin to share family recipe cards here."
      />
    );
  }
  if (cat.error) {
    return (
      <ArchivalEmptyState
        title="Unable to load recipes"
        description="Check your connection or try loading the recipe box again."
        action={
          <button type="button" className={cx(recipeStyles, 'recipe-clear-btn')} onClick={cat.triggerReload}>
            Try again
          </button>
        }
      />
    );
  }
  if (cat.recipes.length === 0) {
    return (
      <RecipeCatalogEmptyState
        activeTab={cat.activeTab}
        hasActiveFilters={cat.hasActiveFilters}
        canCreate={cat.canCreate}
        canPromptSignIn={cat.canPromptSignIn}
        basePath={cat.basePath}
        onClearFilters={cat.handleClearFilters}
        onOpenSignIn={onOpenSignIn}
      />
    );
  }
  return (
    <>
      <ArchivalCardGrid>
        {cat.recipes.map((recipe) => (
          <RecipeCatalogCard
            key={recipe.id}
            recipe={recipe}
            basePath={cat.basePath}
            activeTag={cat.tag}
            canStar={cat.canStar}
            starPending={cat.pendingStarIds.has(recipe.id)}
            onSelectTag={onTagSelect}
            onToggleStar={(r) => {
              void cat.handleToggleStar(r);
            }}
          />
        ))}
      </ArchivalCardGrid>

      {(cat.hasPrevious || cat.hasNext) && (
        <RecipeCatalogPagination
          offset={cat.offset}
          count={cat.recipes.length}
          total={cat.total}
          hasPrevious={cat.hasPrevious}
          hasNext={cat.hasNext}
          onPrevious={() => cat.setOffset((prev) => Math.max(0, prev - CATALOG_PAGE_SIZE))}
          onNext={() => cat.setOffset((prev) => prev + CATALOG_PAGE_SIZE)}
        />
      )}
    </>
  );
};

export const RecipeCatalogPage: React.FC<RecipeCatalogPageProps> = ({ initialTab = 'all' }) => {
  const cat = useRecipeCatalog(initialTab);
  const [signInOpen, setSignInOpen] = useState<boolean>(false);

  const handleTagSelect = (nextTag: string): void => {
    cat.setTag(nextTag);
    cat.setOffset(0);
    cat.syncCatalogParams({ tag: nextTag });
  };

  return (
    <div>
      <ExplorerTopBar />
      <ArchivalPageShell variant="wide" className={cx(recipeStyles, 'recipe-catalog-shell')}>
        <ArchivalBanner className={cx(recipeStyles, 'recipe-catalog-banner')}>
          <div>
            <h1>{cat.pageTitle}</h1>
            <p>{cat.pageDescription}</p>
          </div>
          <div className={cx(recipeStyles, 'recipe-banner-actions')}>
            {!cat.loading && cat.data && (
              <div className={cx(recipeStyles, 'recipe-banner-meta')}>
                <span>{`${cat.total}\u00A0${cat.total === 1 ? 'recipe' : 'recipes'}`}</span>
              </div>
            )}
            {cat.canCreate && (
              <Link to={`${cat.basePath}/new`} className={cx(recipeStyles, 'recipe-primary-btn')}>
                + Add Recipe
              </Link>
            )}
          </div>
        </ArchivalBanner>

        {cat.showFavoritesTab && (
          <ArchivalTabs
            ariaLabel="Recipe catalog view"
            className={cx(recipeStyles, 'recipe-catalog-tabs')}
            tabs={[
              { id: 'all', label: 'All Recipes' },
              { id: 'favorites', label: 'My Favorites' },
            ]}
            activeTabId={cat.activeTab}
            onSelectTab={cat.handleSelectTab}
          />
        )}

        {cat.showFilterBar && (
          <RecipeCatalogFilterBar
            query={cat.query}
            course={cat.course}
            era={cat.era}
            tag={cat.tag}
            ancestorId={cat.ancestorId}
            sort={cat.sort}
            hasActiveFilters={cat.hasActiveFilters}
            secondaryFilterCount={cat.secondaryFilterCount}
            secondaryFiltersExpanded={cat.secondaryFiltersExpanded}
            courseOptions={cat.courseOptions}
            eraOptions={cat.eraOptions}
            tagOptions={cat.tagOptions}
            deceasedPeople={cat.deceasedPeople}
            onQueryChange={(next) => {
              cat.setQuery(next);
              cat.setOffset(0);
              cat.syncCatalogParams({ q: next });
            }}
            onCourseChange={(next) => {
              cat.setCourse(next);
              cat.setOffset(0);
              cat.syncCatalogParams({ course: next });
            }}
            onEraChange={(next) => {
              cat.setEra(next);
              cat.setOffset(0);
              cat.syncCatalogParams({ era: next });
            }}
            onTagChange={handleTagSelect}
            onAncestorChange={(next) => {
              cat.setAncestorId(next);
              cat.setOffset(0);
              cat.syncCatalogParams({ ancestor: next });
            }}
            onSortChange={(next) => {
              cat.setSort(next);
              cat.setOffset(0);
              cat.syncCatalogParams({ sort: next });
            }}
            onToggleMobileFilters={() => cat.setMobileFiltersOpen((prev) => !prev)}
            onClearFilters={cat.handleClearFilters}
          />
        )}

        {(cat.tag || cat.era.trim()) && (
          <div className={cx(recipeStyles, 'recipe-active-filters')}>
            {cat.era.trim() && (
              <ArchivalTagPill
                label={`Era: ${cat.era.trim()}`}
                onRemove={() => {
                  cat.setEra('');
                  cat.setOffset(0);
                  cat.syncCatalogParams({ era: '' });
                }}
              />
            )}
            {cat.tag && <ArchivalTagPill label={`#${cat.tag}`} onRemove={() => handleTagSelect('')} />}
          </div>
        )}

        {cat.starError && (
          <ArchivalToast tone="error" message={cat.starError} onDismiss={() => cat.setStarError(null)} />
        )}

        {cat.error && <ArchivalToast tone="error" message={cat.error} onDismiss={() => cat.setError(null)} />}

        <RecipeCatalogBody cat={cat} onTagSelect={handleTagSelect} onOpenSignIn={() => setSignInOpen(true)} />

        {cat.archiveData && signInOpen && (
          <Suspense fallback={null}>
            <LazySignInModal open={signInOpen} onClose={() => setSignInOpen(false)} />
          </Suspense>
        )}
      </ArchivalPageShell>
      <KinloomFooter />
    </div>
  );
};

export const RecipeFavoritesPage: React.FC = () => <RecipeCatalogPage initialTab="favorites" />;
