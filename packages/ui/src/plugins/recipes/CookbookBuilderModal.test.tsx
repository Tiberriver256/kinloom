/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createStaticRecipesClient,
  type RecipesClient,
  type UiCookbookExportRequest,
} from '../../adapters/recipesClient.js';
import { PENDING_OBJECT_URL_REVOCATIONS_KEY } from '../../browser/download.js';
import type { UiRecipeDetail } from '../../lib/recipes/schemas.js';
import { CookbookBuilderModal } from './CookbookBuilderModal.js';
import { RecipesPluginProvider } from './RecipesContext.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function makeUiRecipe(overrides: Partial<UiRecipeDetail> = {}): UiRecipeDetail {
  return {
    id: overrides.id ?? 'rec_ui_1',
    slug: overrides.slug ?? 'oatmeal-hearth-bread',
    title: overrides.title ?? 'Oatmeal Hearth Bread',
    summary: overrides.summary ?? 'Hearty weekend loaf.',
    story_md: overrides.story_md ?? 'Family kitchen classic.',
    prep_minutes: 25,
    cook_minutes: 45,
    servings: '2 loaves',
    course: overrides.course ?? 'bread',
    source_era: '1930s',
    provenance_note: 'Tin box card.',
    attributed_person_id: 'per_clara',
    attributed_person: {
      id: 'per_clara',
      slug: 'clara-alder',
      full_name: 'Clara Alder',
    },
    tags: ['baking'],
    ingredients: [{ id: 'ing_1', quantity: '3', unit: 'cups', item: 'rolled oats', note: '', group: '' }],
    steps: [{ id: 'stp_1', instruction: 'Bake at 375F until golden.', note: '' }],
    cover_photo_id: overrides.cover_photo_id ?? null,
    cover_photo_url: overrides.cover_photo_url ?? null,
    star_count: overrides.star_count ?? 3,
    comment_count: 0,
    viewer_has_starred: overrides.viewer_has_starred ?? true,
    version: 1,
    created_by_name: 'Archive Steward',
    updated_by_name: 'Archive Steward',
    created_at: '2026-04-01T12:00:00Z',
    updated_at: '2026-04-01T12:00:00Z',
  };
}

let activeRoot: Root | null = null;
let activeContainer: HTMLDivElement | null = null;

afterEach(() => {
  if (activeRoot) {
    act(() => {
      activeRoot?.unmount();
    });
    activeRoot = null;
  }
  if (activeContainer) {
    activeContainer.remove();
    activeContainer = null;
  }
});

describe('CookbookBuilderModal', () => {
  it('renders scope counts, updates live folio preview, and exports cookbook on submit', async () => {
    const recipes = [
      makeUiRecipe({ id: 'rec_1', title: 'Oatmeal Hearth Bread', course: 'bread', viewer_has_starred: true }),
      makeUiRecipe({ id: 'rec_2', title: 'Autumn Apple Pie', course: 'dessert', viewer_has_starred: false }),
    ];
    const baseClient = createStaticRecipesClient({ recipes });
    const exportSpy = vi.fn(async (req: UiCookbookExportRequest) => ({
      blob: new Blob(['%PDF-1.4'], { type: 'application/pdf' }),
      filename: `alder-cookbook.${req.format}`,
      contentType: 'application/pdf',
      recipeCount: 2,
      truncated: false,
    }));
    const client: RecipesClient = {
      ...baseClient,
      exportCookbook: exportSpy,
    };

    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-cookbook');
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    activeContainer = document.createElement('div');
    document.body.append(activeContainer);
    activeRoot = createRoot(activeContainer);

    await act(async () => {
      activeRoot?.render(
        <RecipesPluginProvider
          client={client}
          basePath="/recipes"
          showIndexWidget
          pageTitle="Family Recipes"
          pageDescription="Heirloom recipes"
        >
          <CookbookBuilderModal
            open
            onClose={vi.fn()}
            familyName="Alder"
            activeTab="all"
            hasActiveFilters={false}
            currentFilters={{}}
            currentTotal={2}
            sampleRecipes={recipes}
          />
        </RecipesPluginProvider>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const dialog = activeContainer.querySelector('dialog');
    expect(dialog).not.toBeNull();
    expect(activeContainer.textContent).toContain('Build Family Cookbook');
    expect(activeContainer.textContent).toContain(
      'Gather heirloom recipes into a print-ready PDF, e-book, or portable backup.'
    );
    expect(activeContainer.textContent).toContain('Print-Ready PDF');
    expect(activeContainer.textContent).toContain('6 × 9 in print layout with table of contents');
    expect(activeContainer.textContent).toContain('6 × 9 in · Print PDF');
    expect(activeContainer.textContent).toContain('Ready to build 2 recipes.');
    expect(activeContainer.textContent).not.toMatch(/typst|schema v1|colophon|compile/i);
    expect(activeContainer.textContent).toContain('All Recipes');
    expect(activeContainer.textContent).toContain('My Favorites');

    // Update cookbook title and check live folio preview heading
    const titleInput = activeContainer.querySelector('input[type="text"]') as HTMLInputElement;
    expect(titleInput).not.toBeNull();
    await act(async () => {
      const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      nativeSetter?.call(titleInput, 'Alder Heirloom Kitchen');
      titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(activeContainer.textContent).toContain('Alder Heirloom Kitchen');

    // Switch grouping to Ancestor
    const ancestorBtn = [...activeContainer.querySelectorAll('button[role="radio"]')].find((b) =>
      b.textContent?.includes('Ancestor')
    ) as HTMLButtonElement | undefined;
    expect(ancestorBtn).toBeDefined();
    await act(async () => {
      ancestorBtn?.click();
    });
    expect(activeContainer.textContent).toContain('Contents · Grouped by Ancestor');

    // Switch format to EPUB 3.0 and generate
    const epubBtn = [...activeContainer.querySelectorAll('button[role="radio"]')].find((b) =>
      b.textContent?.includes('EPUB 3.0')
    ) as HTMLButtonElement | undefined;
    expect(epubBtn).toBeDefined();
    await act(async () => {
      epubBtn?.click();
    });

    const generateBtn = [...activeContainer.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Generate Cookbook EPUB')
    ) as HTMLButtonElement | undefined;
    expect(generateBtn).toBeDefined();
    vi.useFakeTimers();
    try {
      await act(async () => {
        generateBtn?.click();
        await Promise.resolve();
      });

      expect(exportSpy).toHaveBeenCalledTimes(1);
      expect(exportSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: 'all',
          format: 'epub',
          title: 'Alder Heirloom Kitchen',
          group_by: 'ancestor',
          include_photos: true,
          include_stories: true,
        })
      );
      expect(activeContainer.textContent).not.toContain('Include as “Family Kitchen” chapter in Family Book');
      // Safari/WebKit requires deferred revocation tracked in PENDING_OBJECT_URL_REVOCATIONS_KEY
      const pendingRevocations = (
        globalThis as typeof globalThis & { [PENDING_OBJECT_URL_REVOCATIONS_KEY]?: Set<number> }
      )[PENDING_OBJECT_URL_REVOCATIONS_KEY];
      expect(pendingRevocations?.size).toBeGreaterThanOrEqual(1);
      expect(revokeObjectUrlSpy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1000);
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:mock-cookbook');
      expect(pendingRevocations?.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }

    createObjectUrlSpy.mockRestore();
    revokeObjectUrlSpy.mockRestore();
  });

  it('covers closed state, favorites/filtered scopes, dedication, content toggles, JSON format, empty preview, and error/unsupported states', async () => {
    const recipes = [
      makeUiRecipe({
        id: 'rec_1',
        title: 'Oatmeal Hearth Bread',
        course: 'bread',
        viewer_has_starred: true,
        attributed_person: null,
      }),
      makeUiRecipe({
        id: 'rec_2',
        title: 'Mystery Dish',
        course: 'unknown_course' as UiRecipeDetail['course'],
        viewer_has_starred: false,
      }),
    ];
    const baseClient = createStaticRecipesClient({ recipes });
    const exportSpy = vi
      .fn()
      .mockResolvedValueOnce({
        blob: new Blob(['{}'], { type: 'application/json' }),
        filename: 'alder-cookbook.json',
        contentType: 'application/json',
        recipeCount: null,
        truncated: false,
      })
      .mockResolvedValueOnce({
        blob: new Blob(['{}'], { type: 'application/json' }),
        filename: 'one-recipe.json',
        contentType: 'application/json',
        recipeCount: 1,
        truncated: false,
      })
      .mockRejectedValueOnce(new Error('Export server busy'))
      .mockRejectedValueOnce('raw failure');

    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-cookbook-2');
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    activeContainer = document.createElement('div');
    document.body.append(activeContainer);
    activeRoot = createRoot(activeContainer);

    const onClose = vi.fn();

    // 1. Closed modal renders nothing
    await act(async () => {
      activeRoot?.render(
        <RecipesPluginProvider
          client={{ ...baseClient, exportCookbook: exportSpy }}
          basePath="/recipes"
          showIndexWidget
          pageTitle="Family Recipes"
          pageDescription="Heirloom recipes"
        >
          <CookbookBuilderModal
            open={false}
            onClose={onClose}
            familyName=""
            activeTab="favorites"
            hasActiveFilters={false}
            currentFilters={{}}
            currentTotal={0}
            sampleRecipes={[]}
          />
        </RecipesPluginProvider>
      );
      await Promise.resolve();
    });
    expect(activeContainer.querySelector('dialog')).toBeNull();

    // 2. Open with active filters, empty sampleRecipes, and familyName ending with "Family"
    const filters = {
      q: 'bread',
      course: 'bread',
      era: '1930s',
      tag: 'baking',
      attributed_person_id: 'per_clara',
    };
    await act(async () => {
      activeRoot?.render(
        <RecipesPluginProvider
          client={{ ...baseClient, exportCookbook: exportSpy }}
          basePath="/recipes"
          showIndexWidget
          pageTitle="Family Recipes"
          pageDescription="Heirloom recipes"
        >
          <CookbookBuilderModal
            key="alder-family-modal"
            open
            onClose={onClose}
            familyName="Alder Family"
            activeTab="all"
            hasActiveFilters
            currentFilters={filters}
            currentTotal={1}
            sampleRecipes={[]}
          />
        </RecipesPluginProvider>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(activeContainer.textContent).toContain('Alder Family Cookbook');
    expect(activeContainer.textContent).toContain('Main Courses');
    expect(activeContainer.textContent).toContain('Ready to build 1 recipe.');

    // Switch to Ancestor grouping with empty sampleRecipes
    const ancestorBtn = [...activeContainer.querySelectorAll('button[role="radio"]')].find((b) =>
      b.textContent?.includes('Ancestor')
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      ancestorBtn?.click();
    });
    expect(activeContainer.textContent).toContain('Shared Family Kitchen');

    // Fill dedication, clear title (fallback), toggle photos & stories checkboxes, select JSON format
    const titleInput = activeContainer.querySelector('input[type="text"]') as HTMLInputElement;
    const dedicationInput = activeContainer.querySelector('textarea') as HTMLTextAreaElement;
    const checkboxes = [...activeContainer.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[];
    const jsonBtn = [...activeContainer.querySelectorAll('button[role="radio"]')].find((b) =>
      b.textContent?.includes('Portable JSON')
    ) as HTMLButtonElement | undefined;
    const filteredScopeBtn = [...activeContainer.querySelectorAll('button[role="radio"]')].find((b) =>
      b.textContent?.includes('Current Filters')
    ) as HTMLButtonElement | undefined;
    const favoritesScopeBtn = [...activeContainer.querySelectorAll('button[role="radio"]')].find((b) =>
      b.textContent?.includes('My Favorites')
    ) as HTMLButtonElement | undefined;

    await act(async () => {
      const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      inputSetter?.call(titleInput, '   ');
      titleInput.dispatchEvent(new Event('input', { bubbles: true }));

      const textareaSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      textareaSetter?.call(dedicationInput, 'For the Alder kitchen.');
      dedicationInput.dispatchEvent(new Event('input', { bubbles: true }));

      checkboxes[0]?.click();
      checkboxes[1]?.click();
      jsonBtn?.click();
      filteredScopeBtn?.click();
    });

    expect(activeContainer.textContent).toContain('Portable JSON · Recipe backup');
    expect(activeContainer.textContent).not.toMatch(/typst|schema v1|colophon|compile/i);
    expect(activeContainer.textContent).toContain('Text edition');
    expect(activeContainer.textContent).toContain('Ingredients & steps');
    expect(activeContainer.textContent).toContain('For the Alder kitchen.');

    const generateBtn = [...activeContainer.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Generate Cookbook JSON')
    ) as HTMLButtonElement | undefined;

    // Submit 1: recipeCount === null -> "your cookbook", passes filters for filtered scope
    await act(async () => {
      generateBtn?.click();
      await Promise.resolve();
    });
    expect(exportSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        scope: 'filtered',
        format: 'json',
        dedication: 'For the Alder kitchen.',
        include_photos: false,
        include_stories: false,
        filters,
      })
    );
    expect(activeContainer.textContent).toContain('Downloaded alder-cookbook.json (your cookbook).');

    // Switch to favorites scope and submit 2: recipeCount === 1 -> "1 recipe"
    await act(async () => {
      favoritesScopeBtn?.click();
    });
    await act(async () => {
      generateBtn?.click();
      await Promise.resolve();
    });
    expect(activeContainer.textContent).toContain('Downloaded one-recipe.json (1 recipe).');

    // Submit 3: Error rejection
    await act(async () => {
      generateBtn?.click();
      await Promise.resolve();
    });
    expect(activeContainer.textContent).toContain('Export server busy');

    // Submit 4: non-Error rejection
    await act(async () => {
      generateBtn?.click();
      await Promise.resolve();
    });
    expect(activeContainer.textContent).toContain('Unable to generate cookbook right now.');

    // 3. Re-render with listRecipes failing, 0 recipes, and unsupported exportCookbook
    const { exportCookbook: _omitExport, ...baseWithoutExport } = baseClient;
    const unsupportedClient: RecipesClient = {
      ...baseWithoutExport,
      listRecipes: vi.fn().mockRejectedValue(new Error('offline')),
    };
    await act(async () => {
      activeRoot?.render(
        <RecipesPluginProvider
          client={unsupportedClient}
          basePath="/recipes"
          showIndexWidget
          pageTitle="Family Recipes"
          pageDescription="Heirloom recipes"
        >
          <CookbookBuilderModal
            open
            onClose={onClose}
            familyName=""
            activeTab="favorites"
            hasActiveFilters={false}
            currentFilters={{}}
            currentTotal={0}
            sampleRecipes={recipes}
          />
        </RecipesPluginProvider>
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    const allScopeBtn = [...activeContainer.querySelectorAll('button[role="radio"]')].find((b) =>
      b.textContent?.includes('All Recipes')
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      allScopeBtn?.click();
    });
    const disabledGenBtn = [...activeContainer.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Generate Cookbook')
    ) as HTMLButtonElement | undefined;
    expect(disabledGenBtn?.disabled).toBe(true);

    // Close button invokes onClose
    const closeBtn = [...activeContainer.querySelectorAll('button')].find((b) => b.textContent === 'Close') as
      | HTMLButtonElement
      | undefined;
    await act(async () => {
      closeBtn?.click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    createObjectUrlSpy.mockRestore();
    revokeObjectUrlSpy.mockRestore();
  });

  it('displays Archival PDF Folio preview with photo frame and page numbers, and reports embedded/skipped photos and engine in footer', async () => {
    const recipes = [
      makeUiRecipe({
        id: 'rec_photo',
        title: 'Oatmeal Hearth Bread',
        course: 'bread',
        cover_photo_id: 'pho_1',
        cover_photo_url: '/media/hearth-bread.jpg',
      }),
    ];
    const baseClient = createStaticRecipesClient({ recipes });
    const exportSpy = vi
      .fn()
      .mockResolvedValueOnce({
        blob: new Blob(['%PDF-1.4'], { type: 'application/pdf' }),
        filename: 'alder-cookbook.pdf',
        contentType: 'application/pdf',
        recipeCount: 24,
        truncated: false,
        engine: 'pure-ts-folio',
        embeddedPhotosCount: 18,
        skippedPhotosCount: 2,
      })
      .mockResolvedValueOnce({
        blob: new Blob(['%PDF-1.7'], { type: 'application/pdf' }),
        filename: 'alder-typst.pdf',
        contentType: 'application/pdf',
        recipeCount: 1,
        truncated: false,
        engine: 'typst',
        embeddedPhotosCount: 1,
        skippedPhotosCount: 0,
      });

    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-pdf');
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    activeContainer = document.createElement('div');
    document.body.append(activeContainer);
    activeRoot = createRoot(activeContainer);

    await act(async () => {
      activeRoot?.render(
        <RecipesPluginProvider
          client={{ ...baseClient, exportCookbook: exportSpy }}
          basePath="/recipes"
          showIndexWidget
          pageTitle="Family Recipes"
          pageDescription="Heirloom recipes"
        >
          <CookbookBuilderModal
            open
            onClose={vi.fn()}
            familyName="Alder"
            activeTab="all"
            hasActiveFilters={false}
            currentFilters={{}}
            currentTotal={24}
            sampleRecipes={recipes}
          />
        </RecipesPluginProvider>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(activeContainer.textContent).toContain('Print-Ready PDF');
    expect(activeContainer.textContent).toContain('6 × 9 in print layout with table of contents');
    expect(activeContainer.textContent).toContain('6 × 9 in · Print PDF');
    expect(activeContainer.textContent).not.toContain('Typst');
    expect(activeContainer.textContent).toContain('p. 4');
    const previewImg = activeContainer.querySelector('img[src="/media/hearth-bread.jpg"]');
    expect(previewImg).not.toBeNull();

    const generateBtn = [...activeContainer.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Generate Cookbook PDF')
    ) as HTMLButtonElement | undefined;
    expect(generateBtn).toBeDefined();

    // 1. Pure-TS engine with embedded & skipped photos
    await act(async () => {
      generateBtn?.click();
      await Promise.resolve();
    });
    expect(activeContainer.textContent).toContain(
      'Downloaded alder-cookbook.pdf (24 recipes · 18 photos embedded · 2 photos skipped · Archival PDF).'
    );

    // 2. Typst engine with 1 photo embedded and 0 skipped
    await act(async () => {
      generateBtn?.click();
      await Promise.resolve();
    });
    expect(activeContainer.textContent).toContain(
      'Downloaded alder-typst.pdf (1 recipe · 1 photo embedded · Typst PDF).'
    );

    createObjectUrlSpy.mockRestore();
    revokeObjectUrlSpy.mockRestore();
  });

  it('omits facets on count queries, skips scopes known from currentTotal, and ignores unchanged filter object re-renders', async () => {
    const recipes = [
      makeUiRecipe({ id: 'rec_1', title: 'Oatmeal Hearth Bread', course: 'bread', viewer_has_starred: true }),
      makeUiRecipe({ id: 'rec_2', title: 'Autumn Apple Pie', course: 'dessert', viewer_has_starred: false }),
    ];
    const baseClient = createStaticRecipesClient({ recipes });
    const listSpy = vi.fn(baseClient.listRecipes.bind(baseClient));
    const client: RecipesClient = {
      ...baseClient,
      listRecipes: listSpy,
    };

    activeContainer = document.createElement('div');
    document.body.append(activeContainer);
    activeRoot = createRoot(activeContainer);

    // 1. Open on All Recipes with no filters: `all` and `filtered` are known from currentTotal -> only fetch favorites with include_facets: false
    await act(async () => {
      activeRoot?.render(
        <RecipesPluginProvider
          client={client}
          basePath="/recipes"
          showIndexWidget
          pageTitle="Family Recipes"
          pageDescription="Heirloom recipes"
        >
          <CookbookBuilderModal
            open
            onClose={vi.fn()}
            familyName="Alder"
            activeTab="all"
            hasActiveFilters={false}
            currentFilters={{}}
            currentTotal={2}
            sampleRecipes={recipes}
          />
        </RecipesPluginProvider>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(listSpy).toHaveBeenCalledTimes(1);
    expect(listSpy).toHaveBeenCalledWith(
      { favorites: true, include_facets: false, limit: 1, offset: 0 },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );

    // 2. Re-render with a new currentFilters object identity containing the same empty primitives -> 0 additional calls
    await act(async () => {
      activeRoot?.render(
        <RecipesPluginProvider
          client={client}
          basePath="/recipes"
          showIndexWidget
          pageTitle="Family Recipes"
          pageDescription="Heirloom recipes"
        >
          <CookbookBuilderModal
            open
            onClose={vi.fn()}
            familyName="Alder"
            activeTab="all"
            hasActiveFilters={false}
            currentFilters={{}}
            currentTotal={2}
            sampleRecipes={recipes}
          />
        </RecipesPluginProvider>
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(listSpy).toHaveBeenCalledTimes(1);

    // 3. Open with active filters on All Recipes: `filtered` is known from currentTotal -> only fetch `all` and `favorites` with include_facets: false
    listSpy.mockClear();
    await act(async () => {
      activeRoot?.render(
        <RecipesPluginProvider
          client={client}
          basePath="/recipes"
          showIndexWidget
          pageTitle="Family Recipes"
          pageDescription="Heirloom recipes"
        >
          <CookbookBuilderModal
            open
            onClose={vi.fn()}
            familyName="Alder"
            activeTab="all"
            hasActiveFilters
            currentFilters={{ q: 'bread', course: 'bread' }}
            currentTotal={1}
            sampleRecipes={recipes}
          />
        </RecipesPluginProvider>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(listSpy).toHaveBeenCalledTimes(2);
    for (const [params] of listSpy.mock.calls) {
      expect(params?.include_facets).toBe(false);
    }

    // 4. Re-render with a new currentFilters object identity containing identical primitives -> 0 additional calls
    await act(async () => {
      activeRoot?.render(
        <RecipesPluginProvider
          client={client}
          basePath="/recipes"
          showIndexWidget
          pageTitle="Family Recipes"
          pageDescription="Heirloom recipes"
        >
          <CookbookBuilderModal
            open
            onClose={vi.fn()}
            familyName="Alder"
            activeTab="all"
            hasActiveFilters
            currentFilters={{ q: 'bread', course: 'bread' }}
            currentTotal={1}
            sampleRecipes={recipes}
          />
        </RecipesPluginProvider>
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(listSpy).toHaveBeenCalledTimes(2);
  });
});
