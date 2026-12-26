/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createStaticRecipesClient,
  type RecipesClient,
  type UiCookbookExportRequest,
} from '../../adapters/recipesClient.js';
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
    cover_photo_id: null,
    cover_photo_url: null,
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
      // Safari/WebKit requires deferred revocation instead of synchronous URL.revokeObjectURL
      expect(revokeObjectUrlSpy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1000);
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:mock-cookbook');
    } finally {
      vi.useRealTimers();
    }

    createObjectUrlSpy.mockRestore();
    revokeObjectUrlSpy.mockRestore();
  });
});
