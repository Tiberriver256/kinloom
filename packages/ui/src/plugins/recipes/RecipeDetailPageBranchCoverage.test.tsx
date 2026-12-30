/** @vitest-environment jsdom */
import {
  type ArchiveBundle,
  compileArchive,
  type KinloomSiteConfig,
  parseKinloomConfig,
} from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecipesClient } from '../../adapters/recipesClient.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import type { UiRecipeDetailResponse } from '../../lib/recipes/apiSchemas.js';
import type { UiRecipePhoto } from '../../lib/recipes/schemas.js';
import { KinloomPluginProvider, useKinloomPluginContext } from '../PluginContext.js';
import { RecipeDetailPage } from './RecipeDetailPage.js';
import { RecipesPluginProvider, useRecipesPlugin } from './RecipesContext.js';
import { useRecipeDetail } from './useRecipeDetail.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: { title: 'Recipe Detail Archive', familyName: 'Alder', gedcomSourceName: 'REC_DET_TEST' },
});

const { bundle: TEST_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  people: [
    {
      id: 'p_ada',
      slug: 'ada-lovelace',
      full_name: 'Ada Lovelace',
      given_name: 'Ada',
      surname: 'Lovelace',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'direct',
      birth_edtf: '1815',
      death_edtf: '1852',
      portrait_url: null,
    },
  ],
  places: [],
  events: [],
  sources: [],
  kinship: [],
});

const PHOTO_1: UiRecipePhoto = {
  id: 'pho-1',
  recipe_id: 'rec-1',
  url: '/media/p1.jpg',
  mime_type: 'image/jpeg',
  size_bytes: 1200,
  width: 800,
  height: 600,
  orientation: 1,
  caption: 'Card Front',
  card_side: 'front',
  sort_order: 0,
  uploaded_by_name: 'Clara',
  created_at: '2026-11-26T10:00:00.000Z',
};

const PHOTO_2: UiRecipePhoto = {
  id: 'pho-2',
  recipe_id: 'rec-1',
  url: '/media/p2.jpg',
  mime_type: 'image/jpeg',
  size_bytes: 1100,
  width: null,
  height: null,
  orientation: 1,
  caption: '',
  card_side: 'back',
  sort_order: 1,
  uploaded_by_name: 'Clara',
  created_at: '2026-11-26T10:05:00.000Z',
};

const DETAIL_RESPONSE: UiRecipeDetailResponse = {
  recipe: {
    id: 'rec-1',
    slug: 'oatmeal-biscuits',
    title: 'Oatmeal Biscuits',
    summary: 'Cast-iron biscuits.',
    story_md: 'Sunday tradition.',
    ingredients: [{ id: 'ing-1', quantity: '2', unit: 'cups', item: 'oats', note: '', group: 'Dry' }],
    steps: [{ id: 'stp-1', instruction: 'Bake 15m.', note: '' }],
    prep_minutes: 10,
    cook_minutes: 15,
    servings: '12',
    course: 'bread',
    tags: ['heirloom'],
    provenance_note: 'Ledger p. 4',
    source_era: '1840s',
    attributed_person_id: 'p_ada',
    attributed_person: { id: 'p_ada', slug: 'ada-lovelace', full_name: 'Ada Lovelace' },
    cover_photo_id: 'pho-1',
    cover_photo_url: '/media/p1.jpg',
    star_count: 2,
    comment_count: 0,
    viewer_has_starred: false,
    version: 1,
    created_by_name: 'Clara',
    updated_by_name: 'Clara',
    created_at: '2026-11-26T10:00:00.000Z',
    updated_at: '2026-11-27T10:00:00.000Z',
  },
  photos: [PHOTO_1, PHOTO_2],
  viewer_has_starred: false,
  permissions: {
    can_edit: true,
    can_delete: true,
    can_upload: true,
    can_star: true,
    can_comment: false,
  },
  media_limits: { max_photo_mb: 10, max_photos_per_recipe: 12 },
};

function makeClient(overrides: Partial<RecipesClient> = {}): RecipesClient {
  return {
    listRecipes: async () => ({
      recipes: [],
      facets: { courses: [], tags: [], eras: [], attributed_people: [] },
      total: 0,
      limit: 20,
      offset: 0,
      page: 1,
      page_size: 20,
      total_pages: 1,
    }),
    getRecipe: async () => DETAIL_RESPONSE,
    createRecipe: async () => {
      throw new Error('unused');
    },
    updateRecipe: async () => {
      throw new Error('unused');
    },
    deleteRecipe: async () => {},
    starRecipe: async () => ({ recipe_id: 'rec-1', star_count: 3, viewer_has_starred: true }),
    unstarRecipe: async () => ({ recipe_id: 'rec-1', star_count: 2, viewer_has_starred: false }),
    uploadRecipePhoto: async () => ({
      photo: PHOTO_2,
      cover_photo_id: 'pho-2',
      cover_photo_url: '/media/p2.jpg',
    }),
    updateRecipePhoto: async () => ({
      photo: PHOTO_2,
      cover_photo_id: 'pho-2',
      cover_photo_url: '/media/p2.jpg',
    }),
    deleteRecipePhoto: async () => {},
    reorderRecipePhotos: async () => ({ photos: [PHOTO_2, PHOTO_1] }),
    ...overrides,
  } as RecipesClient;
}

function RecipeDetailProbe({
  slug,
  onResetSlug,
  probe,
}: {
  readonly slug: string | undefined;
  readonly onResetSlug: () => void;
  readonly probe: { renders: number; latest: ReturnType<typeof useRecipeDetail> | null };
}) {
  const latest = useRecipeDetail(slug, onResetSlug);
  probe.renders += 1;
  probe.latest = latest;
  return (
    <div
      data-loading={String(latest.loading)}
      data-not-found={String(latest.notFound)}
      data-scale={String(latest.scaleFactor)}
      data-checked={String(latest.checkedIds.size)}
    />
  );
}

function SiblingRenderCounter({ counter }: { readonly counter: { count: number } }) {
  useKinloomPluginContext();
  useRecipesPlugin();
  counter.count += 1;
  return null;
}

describe('RecipeDetailPage behavioral interactions and error recovery', () => {
  let container: HTMLDivElement | null = null;
  let root: ReturnType<typeof createRoot> | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
    vi.restoreAllMocks();
  });

  async function mountAt(path: string, client: RecipesClient): Promise<HTMLDivElement> {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        <MemoryRouter initialEntries={[path]}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE}>
            <KinloomPluginProvider plugins={[]}>
              <RecipesPluginProvider
                client={client}
                basePath="/recipes"
                pageTitle="Recipes"
                pageDescription="Desc"
                showIndexWidget={false}
              >
                <Routes>
                  <Route path="/recipes" element={<div data-testid="recipes-list-page">List</div>} />
                  <Route path="/recipes/:slug" element={<RecipeDetailPage />} />
                </Routes>
              </RecipesPluginProvider>
            </KinloomPluginProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
    return container;
  }

  it('handles load errors, not-found responses, star rollback, print, checklist toggle, photo actions, and delete errors', async () => {
    const errDom = await mountAt(
      '/recipes/oatmeal-biscuits',
      makeClient({
        getRecipe: async () => {
          throw new Error('recipe fetch failed');
        },
      })
    );
    expect(errDom.textContent).toContain('recipe fetch failed');

    act(() => {
      root?.unmount();
    });
    container?.remove();

    const notFoundDom = await mountAt('/recipes/missing', makeClient({ getRecipe: async () => null }));
    expect(notFoundDom.textContent).toContain('not found');

    act(() => {
      root?.unmount();
    });
    container?.remove();

    let failStar = true;
    let failCover = true;
    let failReorder = true;
    let failDeleteRecipe = true;

    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    const client = makeClient({
      starRecipe: vi.fn(async () => {
        if (failStar) throw new Error('star failed');
        return { recipe_id: 'rec-1', star_count: 3, viewer_has_starred: true };
      }),
      updateRecipePhoto: vi.fn(async () => {
        if (failCover) throw new Error('cover update failed');
        return { photo: PHOTO_2, cover_photo_id: 'pho-2', cover_photo_url: '/media/p2.jpg' };
      }),
      reorderRecipePhotos: vi.fn(async () => {
        if (failReorder) throw new Error('reorder failed');
        return { photos: [PHOTO_2, PHOTO_1] };
      }),
      deleteRecipe: vi.fn(async () => {
        if (failDeleteRecipe) throw new Error('delete recipe failed');
      }),
    });

    const dom = await mountAt('/recipes/oatmeal-biscuits', client);
    expect(dom.textContent).toContain('Oatmeal Biscuits');

    // Toggle ingredient checkbox on & off
    const ingCb = dom.querySelector<HTMLInputElement>('input[type="checkbox"]');
    act(() => {
      ingCb?.click();
      ingCb?.click();
    });

    // Print button
    const printBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Print')
    );
    act(() => {
      printBtn?.click();
    });
    expect(printSpy).toHaveBeenCalled();

    // Star error rolls back, then star success, then unstar
    const starBtn = dom.querySelector<HTMLButtonElement>('button[aria-pressed]');
    await act(async () => {
      starBtn?.click();
    });
    expect(dom.textContent).toContain('star failed');

    failStar = false;
    await act(async () => {
      starBtn?.click();
    });
    await act(async () => {
      starBtn?.click();
    });

    // Set Cover error then success
    const setCoverBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Set Cover'
    );
    await act(async () => {
      setCoverBtn?.click();
    });
    expect(dom.textContent).toContain('cover update failed');
    failCover = false;
    await act(async () => {
      setCoverBtn?.click();
    });
    expect(dom.textContent).toContain('Primary cover photo updated.');

    // Reorder photo error then success
    const moveRightBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) =>
        b.getAttribute('aria-label')?.toLowerCase().includes('right') || b.textContent?.includes('Move Right')
    );
    if (moveRightBtn) {
      await act(async () => {
        moveRightBtn.click();
      });
      expect(dom.textContent).toContain('reorder failed');
      failReorder = false;
      await act(async () => {
        moveRightBtn.click();
      });
    }

    // Delete recipe error then success navigating to /recipes
    const deleteBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Delete Recipe'
    );
    act(() => {
      deleteBtn?.click();
    });
    const confirmDelBtn = [...dom.querySelectorAll<HTMLButtonElement>('dialog button')].find(
      (b) => b.textContent?.trim() === 'Delete Recipe'
    );
    await act(async () => {
      confirmDelBtn?.click();
    });
    expect(dom.textContent).toContain('delete recipe failed');

    failDeleteRecipe = false;
    act(() => {
      deleteBtn?.click();
    });
    const confirmDelBtn2 = [...dom.querySelectorAll<HTMLButtonElement>('dialog button')].find(
      (b) => b.textContent?.trim() === 'Delete Recipe'
    );
    await act(async () => {
      confirmDelBtn2?.click();
    });
    expect(dom.querySelector('[data-testid="recipes-list-page"]')).not.toBeNull();
  });

  it('performs zero synchronous state updates on mount or slug change and covers fallback error paths', async () => {
    type Deferred = {
      promise: Promise<UiRecipeDetailResponse | null>;
      resolve: (v: UiRecipeDetailResponse | null) => void;
      reject: (e: unknown) => void;
    };
    const makeDeferred = (): Deferred => {
      let resolve!: (v: UiRecipeDetailResponse | null) => void;
      let reject!: (e: unknown) => void;
      const promise = new Promise<UiRecipeDetailResponse | null>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };

    const requests: { slug: string; deferred: Deferred }[] = [];
    const client = makeClient({
      getRecipe: vi.fn((slug: string) => {
        const deferred = makeDeferred();
        requests.push({ slug, deferred });
        return deferred.promise;
      }),
      starRecipe: vi.fn(async () => {
        throw 'non-error star failure';
      }),
      deleteRecipe: vi.fn(async () => {
        throw 'non-error delete failure';
      }),
    });

    const onResetSlug = vi.fn();
    const probe: { renders: number; latest: ReturnType<typeof useRecipeDetail> | null } = {
      renders: 0,
      latest: null,
    };
    const siblingCounter = { count: 0 };
    const getLatest = (): ReturnType<typeof useRecipeDetail> => {
      if (!probe.latest) {
        throw new Error('Expected RecipeDetailProbe to render');
      }
      return probe.latest;
    };

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const renderSlug = async (slug: string | undefined) => {
      await act(async () => {
        root?.render(
          <MemoryRouter>
            <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE}>
              <KinloomPluginProvider plugins={[]}>
                <RecipesPluginProvider
                  client={client}
                  basePath="/recipes"
                  pageTitle="Recipes"
                  pageDescription="Desc"
                  showIndexWidget={false}
                >
                  <SiblingRenderCounter counter={siblingCounter} />
                  <RecipeDetailProbe slug={slug} onResetSlug={onResetSlug} probe={probe} />
                </RecipesPluginProvider>
              </KinloomPluginProvider>
            </ArchiveProvider>
          </MemoryRouter>
        );
      });
    };

    // 1. Mount with undefined slug -> zero extra renders beyond provider renders, notFound=true, loading=false, no reset callback
    await renderSlug(undefined);
    expect(probe.renders).toBe(siblingCounter.count);
    expect(getLatest().loading).toBe(false);
    expect(getLatest().notFound).toBe(true);
    expect(onResetSlug).not.toHaveBeenCalled();

    // 2. Switch to slug-a -> zero extra renders before async settlement
    probe.renders = 0;
    siblingCounter.count = 0;
    await renderSlug('slug-a');
    expect(probe.renders).toBe(siblingCounter.count);
    expect(getLatest().loading).toBe(true);
    expect(getLatest().notFound).toBe(false);
    expect(onResetSlug).toHaveBeenCalledTimes(1);

    // 3. Resolve slug-a and exercise interactive setters + comment count + non-Error failures
    await act(async () => {
      requests[0]?.deferred.resolve(DETAIL_RESPONSE);
      await Promise.resolve();
    });
    expect(getLatest().loading).toBe(false);
    expect(getLatest().detail?.recipe.slug).toBe('oatmeal-biscuits');

    act(() => {
      getLatest().toggleIngredient('ing-1');
      getLatest().setScaleFactor(2);
      getLatest().setError('manual error');
      getLatest().setStarError('manual star error');
      getLatest().setConfirmDeleteOpen(true);
      getLatest().handleCommentCountChange(4);
      getLatest().handleCommentCountChange(4);
      getLatest().setDetail((prev) => prev);
    });
    expect(getLatest().checkedIds.has('ing-1')).toBe(true);
    expect(getLatest().scaleFactor).toBe(2);
    expect(getLatest().error).toBe('manual error');
    expect(getLatest().starError).toBe('manual star error');
    expect(getLatest().confirmDeleteOpen).toBe(true);
    expect(getLatest().detail?.recipe.comment_count).toBe(4);

    act(() => {
      getLatest().setDetail(DETAIL_RESPONSE);
      getLatest().setStarError(null);
      getLatest().setError(null);
    });
    expect(getLatest().starError).toBeNull();
    expect(getLatest().error).toBeNull();

    await act(async () => {
      await getLatest().handleToggleStar();
    });
    expect(getLatest().starError).toBe('Unable to update recipe star right now.');

    await act(async () => {
      await getLatest().handleConfirmDeleteRecipe();
    });
    expect(getLatest().error).toBe('Unable to delete this recipe.');
    expect(getLatest().confirmDeleteOpen).toBe(false);

    // 4. Switch to slug-b -> resets scope-derived state on the single prop-change render
    probe.renders = 0;
    siblingCounter.count = 0;
    await renderSlug('slug-b');
    expect(probe.renders).toBe(siblingCounter.count);
    expect(getLatest().loading).toBe(true);
    expect(getLatest().detail).toBeNull();
    expect(getLatest().checkedIds.size).toBe(0);
    expect(getLatest().scaleFactor).toBe(1);
    expect(getLatest().error).toBeNull();
    expect(getLatest().starError).toBeNull();
    expect(getLatest().confirmDeleteOpen).toBe(false);

    // 5. Switch to slug-c before slug-b settles, then settle slug-b (cancelled resolve)
    await renderSlug('slug-c');
    await act(async () => {
      requests[1]?.deferred.resolve(DETAIL_RESPONSE);
      await Promise.resolve();
    });
    expect(getLatest().loading).toBe(true);
    expect(getLatest().detail).toBeNull();

    // 6. Switch to slug-d before slug-c rejects, verify cancelled reject is ignored, then reject slug-d with non-Error
    await renderSlug('slug-d');
    await act(async () => {
      requests[2]?.deferred.reject(new Error('stale failure'));
      await Promise.resolve();
    });
    expect(getLatest().loading).toBe(true);
    expect(getLatest().error).toBeNull();

    await act(async () => {
      requests[3]?.deferred.reject('non-error load failure');
      await Promise.resolve();
    });
    expect(getLatest().loading).toBe(false);
    expect(getLatest().error).toBe('Unable to load this recipe.');
  });
});
