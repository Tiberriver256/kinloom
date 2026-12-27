import type React from 'react';
import { Suspense, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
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

const LazyCookbookBuilderModal = lazyImport(async () => {
  const module = await import('./CookbookBuilderModal.js');
  return { default: module.CookbookBuilderModal };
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
        title="Family Recipe Box is currently unavailable"
        description="This archive does not have the Family Recipe Box turned on yet. Ask an archive steward to enable it."
      />
    );
  }
  if (cat.error) {
    return (
      <ArchivalEmptyState
        title="Unable to load recipes"
        description={cat.error}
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

function buildCookbookFilters(cat: ReturnType<typeof useRecipeCatalog>) {
  return {
    ...(cat.query.trim() ? { q: cat.query.trim() } : {}),
    ...(cat.course ? { course: cat.course } : {}),
    ...(cat.era.trim() ? { era: cat.era.trim() } : {}),
    ...(cat.tag ? { tag: cat.tag } : {}),
    ...(cat.ancestorId ? { attributed_person_id: cat.ancestorId } : {}),
  };
}

interface RecipeCatalogBannerActionsProps {
  readonly loading: boolean;
  readonly hasData: boolean;
  readonly disabledOnServer: boolean;
  readonly total: number;
  readonly canCreate: boolean;
  readonly basePath: string;
  readonly onOpenCookbook: () => void;
}

const RecipeCatalogBannerActions: React.FC<RecipeCatalogBannerActionsProps> = ({
  loading,
  hasData,
  disabledOnServer,
  total,
  canCreate,
  basePath,
  onOpenCookbook,
}) => (
  <div className={cx(recipeStyles, 'recipe-banner-actions')}>
    {!loading && hasData && (
      <div className={cx(recipeStyles, 'recipe-banner-meta')}>
        <span>{`${total}\u00A0${total === 1 ? 'recipe' : 'recipes'}`}</span>
      </div>
    )}
    {!loading && !disabledOnServer && (
      <button type="button" className={cx(recipeStyles, 'recipe-cookbook-btn')} onClick={onOpenCookbook}>
        <svg
          aria-hidden="true"
          focusable="false"
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
          <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
        </svg>
        <span>Build Cookbook</span>
      </button>
    )}
    {canCreate && (
      <Link to={`${basePath}/new`} className={cx(recipeStyles, 'recipe-primary-btn')}>
        + Add Recipe
      </Link>
    )}
  </div>
);

interface SharedRecipeMediaState {
  readonly sharedMedia?: { readonly file?: File | null; readonly caption?: string };
}

const RecipeSharedMediaToast: React.FC = () => {
  const location = useLocation();
  const [dismissed, setDismissed] = useState(false);
  const incoming = (location.state as SharedRecipeMediaState | null)?.sharedMedia;
  if (!incoming || dismissed) {
    return null;
  }
  const message = incoming.file
    ? `Shared photo ready (${incoming.file.name}). Open a recipe card to attach it.`
    : 'Shared item ready. Open a recipe card to attach a photo.';
  return <ArchivalToast tone="info" message={message} onDismiss={() => setDismissed(true)} />;
};

export const RecipeCatalogPage: React.FC<RecipeCatalogPageProps> = ({ initialTab = 'all' }) => {
  const cat = useRecipeCatalog(initialTab);
  const [signInOpen, setSignInOpen] = useState<boolean>(false);
  const [cookbookOpen, setCookbookOpen] = useState<boolean>(false);

  const familyName =
    cat.archiveData?.siteConfig.site.familyName?.trim() ||
    cat.archiveData?.siteConfig.site.title?.trim() ||
    'Family';

  const currentFilters = buildCookbookFilters(cat);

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
          <RecipeCatalogBannerActions
            loading={cat.loading}
            hasData={Boolean(cat.data)}
            disabledOnServer={cat.disabledOnServer}
            total={cat.total}
            canCreate={cat.canCreate}
            basePath={cat.basePath}
            onOpenCookbook={() => setCookbookOpen(true)}
          />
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

        <RecipeSharedMediaToast />

        {cat.starError && (
          <ArchivalToast tone="error" message={cat.starError} onDismiss={() => cat.setStarError(null)} />
        )}

        <RecipeCatalogBody cat={cat} onTagSelect={handleTagSelect} onOpenSignIn={() => setSignInOpen(true)} />

        {cat.archiveData && signInOpen && (
          <Suspense fallback={null}>
            <LazySignInModal open={signInOpen} onClose={() => setSignInOpen(false)} />
          </Suspense>
        )}

        {cookbookOpen && (
          <Suspense fallback={null}>
            <LazyCookbookBuilderModal
              open={cookbookOpen}
              onClose={() => setCookbookOpen(false)}
              familyName={familyName}
              activeTab={cat.activeTab}
              hasActiveFilters={cat.hasActiveFilters}
              currentFilters={currentFilters}
              currentTotal={cat.total}
              sampleRecipes={cat.recipes}
            />
          </Suspense>
        )}
      </ArchivalPageShell>
      <KinloomFooter />
    </div>
  );
};

export const RecipeFavoritesPage: React.FC = () => <RecipeCatalogPage initialTab="favorites" />;
