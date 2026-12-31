/** @vitest-environment jsdom */
import {
  type ArchiveBundle,
  compileArchive,
  type KinloomSiteConfig,
  parseKinloomConfig,
} from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecipesClient } from '../../adapters/recipesClient.js';
import { KinloomApp } from '../../KinloomApp.js';
import {
  formatWithNonBreakingUnits,
  scaleRecipeIngredient,
  scaleRecipeQuantity,
  scaleRecipeServingsLabel,
} from '../../lib/recipes/culinaryMath.js';
import type { UiRecipeDetail } from '../../lib/recipes/schemas.js';
import { createRecipesUiPlugin } from '../recipesPlugin.js';
import { formatStoryMediaAlt } from '../stories/storyDraftHelpers.js';
import {
  formatCulinaryIngredientParts,
  formatCulinaryServingsLabel,
  formatRecipePhotoAlt,
  inflectCulinaryUnit,
} from './culinaryFormat.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Craft Polish Archive',
    familyName: 'Alder',
    gedcomSourceName: 'REC_CRAFT_TEST',
  },
});

const { bundle: TEST_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  people: [
    {
      id: 'p_lincoln',
      slug: 'abraham-lincoln',
      full_name: 'Abraham Lincoln',
      given_name: 'Abraham',
      surname: 'Lincoln',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1809',
      death_edtf: '1865',
      portrait_url: null,
    },
  ],
  places: [],
  events: [],
  sources: [],
  kinship: [],
});

const SAMPLE_RECIPE: UiRecipeDetail = {
  id: 'rec_johnny',
  slug: 'prairie-johnnycakes',
  title: 'Prairie Johnnycakes',
  summary: 'Stone-ground cornmeal cakes.',
  story_md: 'Baked on hot iron.',
  ingredients: [
    { id: 'i1', quantity: '1½', unit: 'cups', item: 'cornmeal', note: 'coarse', group: 'Dry' },
    { id: 'i2', quantity: '¾', unit: 'tsp', item: 'sea salt', note: '', group: 'Dry' },
    { id: 'i3', quantity: '1', unit: 'cup', item: 'boiling water', note: '', group: 'Wet' },
    { id: 'i4', quantity: '4-5', unit: 'tbsp', item: 'butter', note: '', group: 'Wet' },
  ],
  steps: [{ id: 's1', instruction: 'Whisk cornmeal with boiling water.', note: 'Rest 5 min.' }],
  prep_minutes: 10,
  cook_minutes: 15,
  servings: '2 cakes',
  course: 'breakfast',
  tags: ['heirloom', 'griddle'],
  provenance_note: 'Springfield kitchen box.',
  source_era: 'c. 1852',
  attributed_person_id: 'p_lincoln',
  attributed_person: { id: 'p_lincoln', slug: 'abraham-lincoln', full_name: 'Abraham Lincoln' },
  cover_photo_id: null,
  cover_photo_url: null,
  star_count: 3,
  comment_count: 1,
  viewer_has_starred: true,
  version: 2,
  created_by_name: 'Martha Mercer',
  updated_by_name: 'Martha Mercer',
  created_at: '2026-11-28T10:00:00.000Z',
  updated_at: '2026-11-28T10:00:00.000Z',
};

const SECOND_ERA_RECIPE: UiRecipeDetail = {
  ...SAMPLE_RECIPE,
  id: 'rec_rolls',
  slug: 'farmhouse-rolls',
  title: 'Farmhouse Cardamom Rolls',
  course: 'bread',
  source_era: '1940s',
  viewer_has_starred: false,
};

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, val: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, val);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

async function flushUi(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
}

describe('Recipes craft polish: batch scaling, culinary pluralization, era filter, and dirty back-link guard', () => {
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

  it('scales culinary fractions, mixed numbers, ranges, and inflects singular/plural units and yields', () => {
    expect(formatWithNonBreakingUnits(null)).toBeNull();
    expect(formatWithNonBreakingUnits('45 min')).toBe('45\u00A0min');
    expect(formatWithNonBreakingUnits('1 hr 35 min')).toBe('1\u00A0hr 35\u00A0min');

    expect(scaleRecipeQuantity('', 2)).toBe('');
    expect(scaleRecipeQuantity('1½', 1)).toBe('1½');
    expect(scaleRecipeQuantity('1½', 0)).toBe('1½');
    expect(scaleRecipeQuantity('1½', 2)).toBe('3');
    expect(scaleRecipeQuantity('1½', 0.5)).toBe('¾');
    expect(scaleRecipeQuantity('¾', 2)).toBe('1½');
    expect(scaleRecipeQuantity('1 1/4', 2)).toBe('2½');
    expect(scaleRecipeQuantity('1/3', 2)).toBe('⅔');
    expect(scaleRecipeQuantity('0.7', 0.5)).toBe('0.35');
    expect(scaleRecipeQuantity('4-5', 2)).toBe('8-10');
    expect(scaleRecipeQuantity('2–3', 0.5)).toBe('1–1½');
    expect(scaleRecipeQuantity('pinch', 3)).toBe('pinch');

    expect(inflectCulinaryUnit('cups', '¾')).toBe('cup');
    expect(inflectCulinaryUnit('cup', '2')).toBe('cups');
    expect(inflectCulinaryUnit('Cups', '1')).toBe('Cup');
    expect(inflectCulinaryUnit('loaves', '1')).toBe('loaf');
    expect(inflectCulinaryUnit('loaf', '2')).toBe('loaves');
    expect(inflectCulinaryUnit('tsp', '3')).toBe('tsp');
    expect(inflectCulinaryUnit('cup', '1–1½')).toBe('cups');
    expect(inflectCulinaryUnit('cups', '½–1')).toBe('cup');

    const ing = SAMPLE_RECIPE.ingredients[0]!;
    expect(scaleRecipeIngredient(ing, 1)).toBe(ing);
    expect(formatCulinaryIngredientParts(scaleRecipeIngredient(ing, 0.5))).toEqual({
      measure: '¾ cup',
      rest: 'cornmeal, coarse',
    });
    expect(formatCulinaryIngredientParts(scaleRecipeIngredient(SAMPLE_RECIPE.ingredients[2]!, 2))).toEqual({
      measure: '2 cups',
      rest: 'boiling water',
    });

    expect(scaleRecipeServingsLabel('', 2)).toBe('');
    expect(formatCulinaryServingsLabel('', 2)).toBe('');
    expect(formatCulinaryServingsLabel('2 cakes', 0.5)).toBe('1\u00A0cake');
    expect(formatCulinaryServingsLabel('1 loaf', 2)).toBe('2\u00A0loaves');
    expect(formatCulinaryServingsLabel('8 cakes', 2)).toBe('16\u00A0cakes');
    expect(formatCulinaryServingsLabel('Family pan', 2)).toBe('Family pan');
  });

  it('filters by Era & mobile disclosure on /recipes, pluralizes scaled ingredients/yields on RecipeDetailPage, and guards dirty Back link on RecipeEditorPage', async () => {
    const allRecipes = [SAMPLE_RECIPE, SECOND_ERA_RECIPE];
    const client: RecipesClient = {
      listRecipes: async (params) => {
        const filtered = params?.favorites ? allRecipes.filter((r) => r.viewer_has_starred) : allRecipes;
        return {
          recipes: filtered,
          total: filtered.length,
          limit: 24,
          offset: 0,
          facets: { courses: ['breakfast', 'bread'], tags: ['heirloom', 'griddle'] },
          permissions: { can_create: true, can_star: true },
        };
      },
      getRecipe: async (slug) =>
        slug === SAMPLE_RECIPE.slug
          ? {
              recipe: SAMPLE_RECIPE,
              photos: [],
              viewer_has_starred: true,
              permissions: {
                can_edit: true,
                can_delete: true,
                can_upload: false,
                can_star: true,
                can_comment: false,
              },
            }
          : null,
      listRecipesByPerson: async () => ({ person_id: 'p_lincoln', recipes: [SAMPLE_RECIPE], total: 1 }),
      createRecipe: async () => ({ recipe: SAMPLE_RECIPE }),
      updateRecipe: async () => ({ recipe: SAMPLE_RECIPE }),
    };

    const plugin = createRecipesUiPlugin({ client });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    // 1. /recipes mobile filter disclosure toggle, Era filter, and non-redundant Favorites tab
    await act(async () => {
      root?.render(
        <KinloomApp
          key="craft-catalog"
          siteConfig={SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          plugins={[plugin]}
          initialEntries={['/recipes']}
          session={{
            authenticated: true,
            principal_kind: 'user',
            role: 'admin',
            email: 'martha@archive.example',
            displayName: 'Martha Mercer',
          }}
        />
      );
    });
    await flushUi();

    const filterToggleBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Filters'
    );
    expect(filterToggleBtn?.getAttribute('aria-expanded')).toBe('false');
    await act(async () => {
      filterToggleBtn?.click();
    });
    expect(filterToggleBtn?.getAttribute('aria-expanded')).toBe('true');

    // Filter by Era (`c. 1852`) -> updates list, shows removable Era chip, increments secondary filter badge
    const eraSelect = Array.from(container.querySelectorAll('select')).find((s) =>
      Array.from(s.options).some((o) => o.textContent === 'All eras')
    );
    expect(eraSelect).toBeDefined();
    if (eraSelect) {
      await act(async () => {
        setFieldValue(eraSelect, 'c. 1852');
      });
      await flushUi();
      expect(container.textContent).toContain('Prairie Johnnycakes');
      expect(container.textContent).not.toContain('Farmhouse Cardamom Rolls');
      expect(filterToggleBtn?.textContent).toBe('Filters (1)');

      const removeEraBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Remove Era: c. 1852"]'
      );
      expect(removeEraBtn).not.toBeNull();
      await act(async () => {
        removeEraBtn?.click();
      });
      await flushUi();
      expect(container.textContent).toContain('Farmhouse Cardamom Rolls');
    }

    const sortSelect = Array.from(container.querySelectorAll('select')).find((s) =>
      Array.from(s.options).some((o) => o.value === 'most_starred')
    );
    expect(sortSelect).not.toBeUndefined();
    if (sortSelect) {
      await act(async () => {
        setFieldValue(sortSelect, 'newest');
      });
      expect(filterToggleBtn?.textContent).toBe('Filters (1)');
      await act(async () => {
        setFieldValue(sortSelect, 'most_starred');
      });
      expect(filterToggleBtn?.textContent).toBe('Filters');
    }

    // My Favorites tab does not repeat redundant "Filtered: My Favorites" text
    const favTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((t) =>
      t.textContent?.includes('My Favorites')
    );
    await act(async () => {
      favTab?.click();
    });
    await flushUi();
    expect(container.textContent).not.toContain('Filtered: My Favorites');

    // 2. RecipeDetailPage batch scaling (½×, 1×, 2×, 3×) with unit & yield singular/plural agreement
    await act(async () => {
      root?.render(
        <KinloomApp
          key="craft-detail"
          siteConfig={SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          plugins={[plugin]}
          initialEntries={['/recipes/prairie-johnnycakes']}
          session={{
            authenticated: true,
            principal_kind: 'user',
            role: 'admin',
            email: 'martha@archive.example',
            displayName: 'Martha Mercer',
          }}
        />
      );
    });
    await flushUi();
    const detailDeadline = Date.now() + 2000;
    while (!container.textContent?.includes('1½ cups cornmeal, coarse') && Date.now() < detailDeadline) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 15));
      });
    }
    expect(container.textContent).toContain('1½ cups cornmeal, coarse');
    expect(container.textContent).toContain('1 cup boiling water');
    expect(container.textContent).toContain('2\u00A0cakes');

    const scale2xBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Scale ingredients 2×"]'
    );
    await act(async () => {
      scale2xBtn?.click();
    });
    expect(container.textContent).toContain('3 cups cornmeal, coarse');
    expect(container.textContent).toContain('2 cups boiling water');
    expect(container.textContent).toContain('8-10 tbsp butter');
    expect(container.textContent).toContain('4\u00A0cakes');

    const scaleHalfBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Scale ingredients ½×"]'
    );
    await act(async () => {
      scaleHalfBtn?.click();
    });
    expect(container.textContent).toContain('¾ cup cornmeal, coarse');
    expect(container.textContent).toContain('½ cup boiling water');
    expect(container.textContent).toContain('1\u00A0cake');

    // 3. RecipeEditorPage dirty back-link guard + blur auto-trimming & row blur validation
    await act(async () => {
      root?.render(
        <KinloomApp
          key="craft-edit"
          siteConfig={SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          plugins={[plugin]}
          initialEntries={['/recipes/prairie-johnnycakes/edit']}
          session={{
            authenticated: true,
            principal_kind: 'user',
            role: 'admin',
            email: 'martha@archive.example',
            displayName: 'Martha Mercer',
          }}
        />
      );
    });
    await flushUi();
    const editDeadline = Date.now() + 2000;
    while (!container.querySelector('input[name="title"]') && Date.now() < editDeadline) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 15));
      });
    }

    const titleInput = container.querySelector<HTMLInputElement>('input[name="title"]');
    const slugInput = container.querySelector<HTMLInputElement>('input[name="slug"]');
    expect(titleInput).not.toBeNull();
    act(() => {
      if (titleInput) {
        titleInput.focus();
        setFieldValue(titleInput, '  Prairie Skillet Johnnycakes  ');
        titleInput.blur();
      }
      if (slugInput) {
        slugInput.focus();
        setFieldValue(slugInput, '  prairie-skillet-johnnycakes  ');
        slugInput.blur();
      }
    });
    expect(titleInput?.value).toBe('Prairie Skillet Johnnycakes');
    expect(slugInput?.value).toBe('prairie-skillet-johnnycakes');

    const firstIngItem = container.querySelector<HTMLInputElement>('input[id="i1-item"]');
    const firstStepInst = container.querySelector<HTMLTextAreaElement>('textarea[id="s1-inst"]');
    act(() => {
      if (firstIngItem) {
        firstIngItem.focus();
        setFieldValue(firstIngItem, '');
        firstIngItem.blur();
      }
      if (firstStepInst) {
        firstStepInst.focus();
        setFieldValue(firstStepInst, '');
        firstStepInst.blur();
      }
    });
    expect(container.textContent).toContain('Enter an ingredient name for row 1.');
    expect(container.textContent).toContain('Enter directions for step 1.');

    const backLink = Array.from(container.querySelectorAll('a')).find((a) =>
      a.textContent?.includes('Back to Recipe Card')
    );
    await act(async () => {
      backLink?.click();
    });
    const discardModal = Array.from(container.querySelectorAll('dialog')).find((d) => d.open);
    expect(discardModal?.textContent).toContain('Discard unsaved changes?');

    const keepBtn = Array.from(discardModal?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent === 'Keep Editing'
    );
    await act(async () => {
      keepBtn?.click();
    });
    expect(container.querySelector('input[name="title"]')).not.toBeNull();

    await act(async () => {
      backLink?.click();
    });
    const openModal2 = Array.from(container.querySelectorAll('dialog')).find((d) => d.open);
    const discardBtn = Array.from(openModal2?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent === 'Discard Changes'
    );
    await act(async () => {
      discardBtn?.click();
    });
    await flushUi();
    expect(container.querySelector('input[name="title"]')).toBeNull();
    expect(container.textContent).toContain('Preparation Steps');
  });

  it('locks recipe catalog heirloom cards to a strict 16:10 frame with object-fit contain so portrait scans never stretch or crop', async () => {
    const portraitCardRecipe: UiRecipeDetail = {
      ...SAMPLE_RECIPE,
      id: 'rec_portrait_scan',
      slug: 'portrait-card-gingerbread',
      title: 'Portrait Heirloom Gingerbread',
      cover_photo_id: 'ph_portrait',
      cover_photo_url: '/media/portrait-heirloom-card.png',
    };
    const plugin = createRecipesUiPlugin({ staticRecipes: [portraitCardRecipe] });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        <KinloomApp
          siteConfig={SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          initialEntries={['/recipes']}
          plugins={[plugin]}
        />
      );
    });
    await flushUi();

    const mediaLink = container.querySelector<HTMLAnchorElement>('a.recipe-card-media');
    const img = mediaLink?.querySelector<HTMLImageElement>('img.recipe-card-img');
    expect(mediaLink).not.toBeNull();
    expect(mediaLink?.getAttribute('aria-label')).toBe('View Portrait Heirloom Gingerbread');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('alt')).toBe('Recipe card for Portrait Heirloom Gingerbread');
  });

  it('gives fallback recipe cards an accessible media link name and renders photo figcaptions as direct children of figure', async () => {
    const photoDetailClient: RecipesClient = {
      listRecipes: async () => ({
        recipes: [SAMPLE_RECIPE],
        total: 1,
        limit: 24,
        offset: 0,
        facets: { courses: ['breakfast'], tags: ['heirloom'] },
        permissions: { can_create: false, can_star: false },
      }),
      getRecipe: async () => ({
        recipe: SAMPLE_RECIPE,
        photos: [
          {
            id: 'ph-front',
            recipe_id: SAMPLE_RECIPE.id,
            url: '/media/johnnycakes-front.jpg',
            mime_type: 'image/jpeg',
            size_bytes: 1200,
            width: 800,
            height: 500,
            orientation: 1,
            caption: 'Handwritten card front',
            card_side: 'front',
            sort_order: 0,
            uploaded_by_name: 'Martha Mercer',
            created_at: '2026-11-28T10:00:00.000Z',
          },
        ],
        viewer_has_starred: false,
        permissions: {
          can_edit: false,
          can_delete: false,
          can_upload: false,
          can_star: false,
          can_comment: false,
        },
      }),
      listRecipesByPerson: async () => ({ person_id: 'p_lincoln', recipes: [SAMPLE_RECIPE], total: 1 }),
    };

    const plugin = createRecipesUiPlugin({ client: photoDetailClient });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    // 1. Catalog card without cover photo has aria-hidden emblem but non-empty accessible link label
    await act(async () => {
      root?.render(
        <KinloomApp
          key="fallback-catalog"
          siteConfig={SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          initialEntries={['/recipes']}
          plugins={[plugin]}
        />
      );
    });
    await flushUi();

    const fallbackLink = container.querySelector<HTMLAnchorElement>('a.recipe-card-media');
    expect(fallbackLink).not.toBeNull();
    expect(fallbackLink?.getAttribute('aria-label')).toBe('View Prairie Johnnycakes');
    expect(fallbackLink?.querySelector('.recipe-card-emblem')?.getAttribute('aria-hidden')).toBe('true');

    // 2. Detail page photo gallery renders <figcaption> as direct child of <figure>, outside <button>
    await act(async () => {
      root?.render(
        <KinloomApp
          key="photo-detail"
          siteConfig={SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          initialEntries={['/recipes/prairie-johnnycakes']}
          plugins={[plugin]}
        />
      );
    });
    await flushUi();

    const figure = container.querySelector<HTMLElement>('figure.recipe-gallery-card');
    const photoButton = figure?.querySelector<HTMLButtonElement>('button.recipe-gallery-btn');
    const figcaption = figure?.querySelector<HTMLElement>('figcaption.recipe-gallery-caption');
    expect(figure).not.toBeNull();
    expect(photoButton).not.toBeNull();
    expect(figcaption).not.toBeNull();
    expect(figcaption?.parentElement).toBe(figure);
    expect(figcaption?.id).toBeTruthy();
    expect(photoButton?.getAttribute('aria-labelledby')).toBe(figcaption?.id);
    expect(photoButton?.querySelector('figcaption')).toBeNull();
    expect(photoButton?.querySelector('img')?.getAttribute('alt')).toBe(
      'Prairie Johnnycakes recipe card, front side'
    );
  });

  it('generates non-duplicating, lead-in-free alt text for recipe photos and story media', () => {
    expect(formatRecipePhotoAlt('Oatmeal Biscuits', 'front', 'Card Front')).toBe(
      'Oatmeal Biscuits recipe card, front side'
    );
    expect(formatRecipePhotoAlt('Oatmeal Biscuits', 'dish', 'Served warm')).toBe('Prepared Oatmeal Biscuits');
    expect(
      formatRecipePhotoAlt('Oatmeal Biscuits', 'front', 'Oatmeal Biscuits recipe card, front side')
    ).toBe('');

    expect(formatStoryMediaAlt('Photo of a cedar homestead barn', 'Homestead barn, 1894')).toBe(
      'A cedar homestead barn'
    );
    expect(formatStoryMediaAlt('This is an image of handwritten ledger notes', 'Ledger page')).toBe(
      'Handwritten ledger notes'
    );
    expect(formatStoryMediaAlt('CEDAR HOMESTEAD BARN', 'Homestead barn, 1894')).toBe('Cedar homestead barn');
    expect(formatStoryMediaAlt('Homestead barn, 1894.', 'Homestead barn, 1894')).toBe('');
  });
});
