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
  type UiRecipeDetail,
} from '../../lib/recipesModel.js';
import { createRecipesUiPlugin } from '../recipesPlugin.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Craft Polish Archive',
    familyName: 'Stout',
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
    { id: 'i3', quantity: '1 1/4', unit: 'cups', item: 'boiling water', note: '', group: 'Wet' },
    { id: 'i4', quantity: '4-5', unit: 'tbsp', item: 'butter', note: '', group: 'Wet' },
  ],
  steps: [{ id: 's1', instruction: 'Whisk cornmeal with boiling water.', note: 'Rest 5 min.' }],
  prep_minutes: 10,
  cook_minutes: 15,
  servings: '8 cakes',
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

describe('Recipes craft polish: batch scaling, mobile filter disclosure, and dirty back-link guard', () => {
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

  it('scales culinary fractions, mixed numbers, slash ratios, ranges, decimals, and servings labels cleanly', () => {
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

    const ing = SAMPLE_RECIPE.ingredients[0]!;
    expect(scaleRecipeIngredient(ing, 1)).toBe(ing);
    expect(scaleRecipeIngredient(ing, 2).quantity).toBe('3');

    expect(scaleRecipeServingsLabel('', 2)).toBe('');
    expect(scaleRecipeServingsLabel('8 cakes', 1)).toBe('8\u00A0cakes');
    expect(scaleRecipeServingsLabel('8 cakes', 2)).toBe('16\u00A0cakes');
    expect(scaleRecipeServingsLabel('8 cakes', 0.5)).toBe('4\u00A0cakes');
    expect(scaleRecipeServingsLabel('Family pan', 2)).toBe('Family pan');
  });

  it('scales ingredients & yield on RecipeDetailPage, toggles mobile Filters on /recipes, and guards dirty Back link on RecipeEditorPage', async () => {
    const client: RecipesClient = {
      listRecipes: async () => ({
        recipes: [SAMPLE_RECIPE],
        total: 1,
        limit: 24,
        offset: 0,
        facets: { courses: ['breakfast'], tags: ['heirloom', 'griddle'] },
        permissions: { can_create: true, can_star: true },
      }),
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

    // 1. /recipes mobile filter disclosure toggle + sort reset to most_starred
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

    // 2. RecipeDetailPage batch scaling (½x, 1x, 2x, 3x)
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
    expect(container.textContent).toContain('1½ cups cornmeal, coarse');
    expect(container.textContent).toContain('8\u00A0cakes');

    const scale2xBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Scale ingredients 2×"]'
    );
    await act(async () => {
      scale2xBtn?.click();
    });
    expect(container.textContent).toContain('3 cups cornmeal, coarse');
    expect(container.textContent).toContain('2½ cups boiling water');
    expect(container.textContent).toContain('8-10 tbsp butter');
    expect(container.textContent).toContain('16\u00A0cakes');

    const scaleHalfBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Scale ingredients ½×"]'
    );
    await act(async () => {
      scaleHalfBtn?.click();
    });
    expect(container.textContent).toContain('¾ cups cornmeal, coarse');
    expect(container.textContent).toContain('4\u00A0cakes');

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

    // Blur validation on ingredient item & step instruction when row has unit/note but empty item/instruction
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

    // Clicking Back link while dirty opens Discard modal; Keep Editing stays on /edit; Discard Changes leaves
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
});
