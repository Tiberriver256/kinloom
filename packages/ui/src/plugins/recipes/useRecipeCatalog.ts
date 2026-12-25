import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useStatusAnnouncement } from '../../components/StatusAnnouncer.js';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import { computeOptimisticStarState } from '../../lib/recipes/apiParsers.js';
import type { UiRecipeListResponse } from '../../lib/recipes/apiSchemas.js';
import { normalizeCatalogSortMode, type UiCatalogSortOption } from '../../lib/recipes/catalogFilter.js';
import { UI_RECIPE_COURSES, type UiRecipeCourse, type UiRecipeSummary } from '../../lib/recipes/schemas.js';
import { formatReaderLoadError } from '../../lib/vocabulary.js';
import { useKinloomPluginContext } from '../PluginContext.js';
import { useRecipesPlugin } from './RecipesContext.js';
import {
  applyCatalogParamUpdates,
  applyConfirmedStarUpdate,
  applyOptimisticStarUpdate,
  CATALOG_ERA_FETCH_LIMIT,
  CATALOG_PAGE_SIZE,
  type CatalogParamUpdates,
  countSecondaryFilters,
  filterRecipesByEra,
  hasInitialSecondaryFilters,
  mergeKnownEras,
  parseInitialCourse,
  rollbackStarUpdate,
} from './recipeCatalogHelpers.js';

function resolveDerivedTab(
  initialTab: 'all' | 'favorites',
  searchParams: URLSearchParams
): 'all' | 'favorites' {
  const fav = searchParams.get('favorites');
  return initialTab === 'favorites' || fav === '1' || fav === 'true' ? 'favorites' : 'all';
}

function computeCatalogUiFlags(
  data: UiRecipeListResponse | null,
  activeTab: 'all' | 'favorites',
  disabledOnServer: boolean,
  hasActiveFilters: boolean,
  recipesLength: number,
  canCreate: boolean,
  archiveData: ReturnType<typeof useOptionalArchiveData>,
  session: ReturnType<typeof useOptionalArchiveData> extends infer A
    ? A extends { readonly session: infer S }
      ? S | null
      : null
    : null
) {
  const showFilterBar = !disabledOnServer && (hasActiveFilters || recipesLength > 0);
  const canPromptSignIn = Boolean(
    !canCreate &&
      archiveData &&
      session?.principal_kind !== 'user' &&
      (archiveData.authProviders.magicLink ||
        archiveData.authProviders.google ||
        session?.principal_kind === 'anonymous')
  );
  const showFavoritesTab =
    data === null ||
    data.permissions === undefined ||
    data.permissions.can_star !== false ||
    activeTab === 'favorites';

  return { showFilterBar, canPromptSignIn, showFavoritesTab };
}

function useRecipeCatalogFilters(initialTab: 'all' | 'favorites', basePath: string) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const derivedTab = resolveDerivedTab(initialTab, searchParams);
  const tabSyncKey = `${initialTab}:${searchParams.toString()}`;
  const [prevTabSyncKey, setPrevTabSyncKey] = useState<string>(tabSyncKey);
  const [activeTab, setActiveTab] = useState<'all' | 'favorites'>(derivedTab);
  const [query, setQuery] = useState<string>(() => searchParams.get('q') ?? '');
  const [course, setCourse] = useState<UiRecipeCourse | ''>(() =>
    parseInitialCourse(searchParams.get('course'))
  );
  const [era, setEra] = useState<string>(() => searchParams.get('era')?.trim() ?? '');
  const [tag, setTag] = useState<string>(() => searchParams.get('tag')?.trim().toLowerCase() ?? '');
  const [ancestorId, setAncestorId] = useState<string>(() => searchParams.get('ancestor') ?? '');
  const [sort, setSort] = useState<UiCatalogSortOption>(() =>
    normalizeCatalogSortMode(searchParams.get('sort'))
  );
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState<boolean>(() =>
    hasInitialSecondaryFilters(searchParams)
  );
  const [offset, setOffset] = useState<number>(0);

  if (prevTabSyncKey !== tabSyncKey) {
    setPrevTabSyncKey(tabSyncKey);
    setActiveTab(derivedTab);
    setOffset(0);
  }

  const syncCatalogParams = useCallback(
    (updates: CatalogParamUpdates) => {
      setSearchParams(applyCatalogParamUpdates(searchParams, updates), { replace: true });
    },
    [searchParams, setSearchParams]
  );

  const handleClearFilters = (): void => {
    setQuery('');
    setCourse('');
    setEra('');
    setTag('');
    setAncestorId('');
    setOffset(0);
    syncCatalogParams({ q: '', course: '', era: '', tag: '', ancestor: '' });
  };

  const handleSelectTab = (tabId: string): void => {
    const nextTab = tabId === 'favorites' ? 'favorites' : 'all';
    setActiveTab(nextTab);
    setOffset(0);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('favorites');
    const qs = nextParams.toString();
    const targetPath = nextTab === 'favorites' ? `${basePath}/favorites` : basePath;
    void navigate(qs ? `${targetPath}?${qs}` : targetPath, { replace: true });
  };

  const hasActiveFilters = Boolean(query.trim() || course || era.trim() || tag || ancestorId);
  const secondaryFilterCount = countSecondaryFilters(course, era, tag, ancestorId, sort);

  return {
    activeTab,
    query,
    course,
    era,
    tag,
    ancestorId,
    sort,
    mobileFiltersOpen,
    offset,
    hasActiveFilters,
    secondaryFilterCount,
    secondaryFiltersExpanded: mobileFiltersOpen || secondaryFilterCount > 0,
    setQuery,
    setCourse,
    setEra,
    setTag,
    setAncestorId,
    setSort,
    setMobileFiltersOpen,
    setOffset,
    syncCatalogParams,
    handleClearFilters,
    handleSelectTab,
  };
}

function formatRecipeCountAnnouncement(total: number): string {
  if (total === 0) {
    return 'No recipes found.';
  }
  return `${total} ${total === 1 ? 'recipe' : 'recipes'} found.`;
}

export function useRecipeCatalog(initialTab: 'all' | 'favorites') {
  const { client, basePath, pageTitle, pageDescription } = useRecipesPlugin();
  const archiveData = useOptionalArchiveData();
  const hasSessionLoader = Boolean(archiveData?.dataSource.getSession);
  const session = archiveData?.session ?? null;
  const canReadArchive = archiveData?.capabilities.canReadArchive;
  const { searchDeceasedPeople } = useKinloomPluginContext();

  const filters = useRecipeCatalogFilters(initialTab, basePath);
  const [reloadTick, setReloadTick] = useState<number>(0);
  const [data, setData] = useState<UiRecipeListResponse | null>(null);
  const [knownEras, setKnownEras] = useState<readonly string[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [starError, setStarError] = useState<string | null>(null);
  const [pendingStarIds, setPendingStarIds] = useState<ReadonlySet<string>>(() => new Set());
  const [disabledOnServer, setDisabledOnServer] = useState<boolean>(false);
  const {
    message: statusAnnouncement,
    announce: announceStatus,
    clear: clearStatus,
  } = useStatusAnnouncement({ debounceMs: 250 });

  const deceasedPeople = useMemo(() => searchDeceasedPeople('', 100), [searchDeceasedPeople]);
  const hasEraFilter = filters.era.trim().length > 0;

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadTick triggers explicit retry
  useEffect(() => {
    if (hasSessionLoader && session === null) {
      return undefined;
    }
    if (hasSessionLoader && session?.principal_kind === 'anonymous' && canReadArchive === false) {
      setData(null);
      setError(null);
      setLoading(false);
      clearStatus();
      return undefined;
    }
    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
    setError(null);
    announceStatus('Loading family recipes…', { immediate: true });

    void client
      .listRecipes(
        {
          q: filters.query.trim() || undefined,
          course: filters.course || undefined,
          tag: filters.tag || undefined,
          attributed_person_id: filters.ancestorId || undefined,
          favorites: filters.activeTab === 'favorites',
          sort: filters.sort,
          limit: hasEraFilter ? CATALOG_ERA_FETCH_LIMIT : CATALOG_PAGE_SIZE,
          offset: hasEraFilter ? 0 : filters.offset,
        },
        { signal: controller.signal }
      )
      .then((res) => {
        if (cancelled) {
          return;
        }
        setDisabledOnServer(res === null);
        setData(res);
        if (res !== null) {
          setKnownEras((prev) => mergeKnownEras(prev, res.recipes));
          const { total: nextTotal } = filterRecipesByEra(
            res.recipes,
            filters.era.trim().toLowerCase(),
            res.total,
            filters.offset
          );
          announceStatus(formatRecipeCountAnnouncement(nextTotal));
        } else {
          announceStatus('Family Recipe Box is currently unavailable.', { immediate: true });
        }
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(
            formatReaderLoadError(
              err instanceof Error ? err.message : undefined,
              'Unable to load recipes right now. Please try again.'
            )
          );
          announceStatus('Unable to load recipes.', { immediate: true });
          setLoading(false);
        }
      });

    return (): void => {
      cancelled = true;
      controller.abort();
    };
  }, [
    announceStatus,
    clearStatus,
    client,
    filters.query,
    filters.course,
    filters.era,
    hasEraFilter,
    filters.tag,
    filters.ancestorId,
    filters.activeTab,
    filters.sort,
    filters.offset,
    reloadTick,
    hasSessionLoader,
    session,
    canReadArchive,
  ]);

  const courseOptions = useMemo<readonly UiRecipeCourse[]>(
    () => (data && data.facets.courses.length > 0 ? data.facets.courses : UI_RECIPE_COURSES),
    [data]
  );

  const eraOptions = useMemo<readonly string[]>(() => {
    const set = new Set(knownEras);
    if (filters.era.trim()) {
      set.add(filters.era.trim());
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [knownEras, filters.era]);

  const rawRecipes = useMemo(() => data?.recipes ?? [], [data]);
  const { recipes, total } = useMemo(
    () => filterRecipesByEra(rawRecipes, filters.era.trim().toLowerCase(), data?.total ?? 0, filters.offset),
    [rawRecipes, filters.era, data?.total, filters.offset]
  );

  const canCreate = Boolean(data?.permissions?.can_create && client.createRecipe);
  const canStar = Boolean(data?.permissions?.can_star && client.starRecipe && client.unstarRecipe);
  const flags = computeCatalogUiFlags(
    data,
    filters.activeTab,
    disabledOnServer,
    filters.hasActiveFilters,
    recipes.length,
    canCreate,
    archiveData,
    session
  );

  const handleToggleStar = async (recipe: UiRecipeSummary): Promise<void> => {
    if (!canStar || !client.starRecipe || !client.unstarRecipe || pendingStarIds.has(recipe.id)) {
      return;
    }
    const targetStarred = !recipe.viewer_has_starred;
    const prevStarState = {
      star_count: recipe.star_count,
      viewer_has_starred: recipe.viewer_has_starred,
    };
    const optimistic = computeOptimisticStarState(prevStarState, targetStarred);
    const removingFromFavorites = filters.activeTab === 'favorites' && !targetStarred;
    const originalIndex = rawRecipes.findIndex((item) => item.id === recipe.id);

    setStarError(null);
    setPendingStarIds((prev) => new Set(prev).add(recipe.id));
    setData((prev) => applyOptimisticStarUpdate(prev, recipe.id, optimistic, removingFromFavorites));

    try {
      const result = targetStarred
        ? await client.starRecipe(recipe.slug)
        : await client.unstarRecipe(recipe.slug);
      setData((prev) => applyConfirmedStarUpdate(prev, recipe.id, result));
    } catch (err: unknown) {
      setData((prev) =>
        rollbackStarUpdate(prev, recipe, prevStarState, removingFromFavorites, originalIndex)
      );
      setStarError(err instanceof Error ? err.message : 'Unable to update recipe star right now.');
    } finally {
      setPendingStarIds((prev) => {
        const next = new Set(prev);
        next.delete(recipe.id);
        return next;
      });
    }
  };

  return {
    ...filters,
    basePath,
    pageTitle,
    pageDescription,
    archiveData,
    deceasedPeople,
    data,
    loading,
    error,
    starError,
    statusAnnouncement,
    pendingStarIds,
    disabledOnServer,
    courseOptions,
    eraOptions,
    tagOptions: data?.facets.tags ?? [],
    recipes,
    total,
    canCreate,
    canStar,
    ...flags,
    hasPrevious: filters.offset > 0,
    hasNext: filters.offset + recipes.length < total,
    triggerReload: () => setReloadTick((t) => t + 1),
    setError,
    setStarError,
    handleToggleStar,
  };
}
