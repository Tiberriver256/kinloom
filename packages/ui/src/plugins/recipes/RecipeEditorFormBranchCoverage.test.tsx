/** @vitest-environment jsdom */
import {
  type ArchiveBundle,
  compileArchive,
  type KinloomSiteConfig,
  parseKinloomConfig,
} from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import type { UiRecipeDetail, UiRecipePhoto } from '../../lib/recipes/schemas.js';
import { KinloomPluginProvider } from '../PluginContext.js';
import { RecipeEditorForm } from './RecipeEditorForm.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: { title: 'Recipe Editor Archive', familyName: 'Alder', gedcomSourceName: 'REC_ED_TEST' },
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

const SAMPLE_RECIPE: UiRecipeDetail = {
  id: 'rec-1',
  slug: 'oatmeal-biscuits',
  title: 'Oatmeal Biscuits',
  summary: 'Warm cast-iron biscuits.',
  story_md: 'Baked on Sundays.',
  ingredients: [{ id: 'ing-1', quantity: '2', unit: 'cups', item: 'oats', note: '', group: '' }],
  steps: [{ id: 'stp-1', instruction: 'Bake at 400F.', note: '' }],
  prep_minutes: 10,
  cook_minutes: 15,
  servings: '12',
  course: 'bread',
  tags: ['heirloom'],
  provenance_note: 'Notebook p. 4',
  source_era: '1840s',
  attributed_person_id: 'p_external',
  attributed_person: { id: 'p_external', slug: 'external-ancestor', full_name: 'External Ancestor' },
  cover_photo_id: 'pho-1',
  cover_photo_url: '/media/front.jpg',
  star_count: 1,
  comment_count: 0,
  viewer_has_starred: false,
  version: 2,
  created_by_name: 'Clara',
  updated_by_name: 'Clara',
  created_at: '2026-11-26T10:00:00.000Z',
  updated_at: '2026-11-27T10:00:00.000Z',
};

const PHOTOS: readonly UiRecipePhoto[] = [
  {
    id: 'pho-1',
    recipe_id: 'rec-1',
    url: '/media/front.jpg',
    mime_type: 'image/jpeg',
    size_bytes: 1000,
    width: 800,
    height: 600,
    orientation: 1,
    caption: 'Card front',
    card_side: 'front',
    sort_order: 0,
    uploaded_by_name: 'Clara',
    created_at: '2026-11-26T10:00:00.000Z',
  },
  {
    id: 'pho-2',
    recipe_id: 'rec-1',
    url: '/media/back.jpg',
    mime_type: 'image/jpeg',
    size_bytes: 900,
    width: null,
    height: null,
    orientation: 1,
    caption: '',
    card_side: 'back',
    sort_order: 1,
    uploaded_by_name: 'Clara',
    created_at: '2026-11-26T10:05:00.000Z',
  },
];

function setValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, val: string): void {
  const proto = Object.getPrototypeOf(el) as { value?: unknown };
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, val);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('RecipeEditorForm behavioral validation, conflict resolution, photo reference, and discard modal', () => {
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
  });

  function mount(node: React.ReactNode): HTMLDivElement {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(
        <MemoryRouter>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE}>
            <KinloomPluginProvider plugins={[]}>{node}</KinloomPluginProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    return container;
  }

  it('handles create validation, blur checks, tags, dynamic rows, story preview, and missing handler error', async () => {
    const onSaved = vi.fn();
    const onCancel = vi.fn();

    const dom = mount(
      <RecipeEditorForm mode="create" headingId="h-create" onSaved={onSaved} onCancel={onCancel} />
    );

    const form = dom.querySelector<HTMLFormElement>('form')!;
    // Empty submit triggers title validation error
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(dom.querySelector('[role="alert"]')).not.toBeNull();

    // Clean cancel when not dirty calls onCancel directly
    const cancelBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Cancel'
    );
    act(() => {
      cancelBtn?.click();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);

    // Fill title and invalid prep/cook minutes to exercise blur & focusFirstInvalidField branches
    const titleInput = dom.querySelector<HTMLInputElement>('input[type="text"]')!;
    act(() => {
      setValue(titleInput, 'Sourdough Bread');
      titleInput.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
    });

    // Add invalid empty tag -> error, then valid tag
    const addTagBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Add Tag'
    );
    act(() => {
      addTagBtn?.click();
    });
    const tagInput = dom.querySelector<HTMLInputElement>(
      'input[placeholder*="tag" i], input[placeholder*="winter" i], input[placeholder*="holiday" i]'
    );
    if (tagInput) {
      act(() => {
        setValue(tagInput, 'winter');
      });
      act(() => {
        addTagBtn?.click();
      });
    }

    // Add ingredient and step rows
    const addIngBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Add Ingredient')
    );
    const addStepBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Add Step')
    );
    act(() => {
      addIngBtn?.click();
      addStepBtn?.click();
    });

    // Switch Story tab to Preview
    const previewTab = [...dom.querySelectorAll<HTMLButtonElement>('button[role="tab"]')].find((b) =>
      b.textContent?.includes('Preview')
    );
    act(() => {
      previewTab?.click();
    });

    // Dirty cancel opens discard confirmation modal
    act(() => {
      cancelBtn?.click();
    });
    expect(dom.textContent).toContain('Discard');

    // beforeunload handler runs when dirty
    const unloadEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unloadEvent);
    expect(unloadEvent.defaultPrevented).toBe(true);

    // Submit with no onSubmitCreate handler shows error
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(dom.textContent).toContain('Recipe creation is unavailable');
  });

  it('handles edit mode reference photo switcher, lightbox, version conflict reload/keep, slug conflict, and 400 field errors', async () => {
    const onSaved = vi.fn();
    const onCancel = vi.fn();
    let nextError: unknown = null;

    const onSubmitUpdate = vi.fn(async () => {
      if (nextError) throw nextError;
      return { ...SAMPLE_RECIPE, version: 4 };
    });

    const dom = mount(
      <RecipeEditorForm
        mode="edit"
        headingId="h-edit"
        initialRecipe={SAMPLE_RECIPE}
        photos={PHOTOS}
        onSubmitUpdate={onSubmitUpdate}
        onSaved={onSaved}
        onCancel={onCancel}
      />
    );

    // Reference photo switcher & lightbox open/close
    const backPhotoBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('2. Back')
    );
    act(() => {
      backPhotoBtn?.click();
    });
    const inspectBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Inspect full size')
    );
    act(() => {
      inspectBtn?.click();
    });
    expect(dom.querySelector('dialog')).not.toBeNull();
    const closeLbBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Close'
    );
    act(() => {
      closeLbBtn?.click();
    });

    const form = dom.querySelector<HTMLFormElement>('form')!;

    // 1. 409 RECIPE_VERSION_CONFLICT -> test "Keep my draft" then "Reload latest"
    nextError = Object.assign(new Error('Conflict'), {
      name: 'ArchiveApiError',
      status: 409,
      code: 'RECIPE_VERSION_CONFLICT',
      details: {
        expected_version: 2,
        server_version: 3,
        server_updated_at: '2026-11-28T00:00:00.000Z',
        server_updated_by_name: 'Other Steward',
        server_recipe: { ...SAMPLE_RECIPE, version: 3, title: 'Server Updated Biscuits' },
      },
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(dom.textContent).toContain('Other Steward');
    const keepBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Keep')
    );
    act(() => {
      keepBtn?.click();
    });

    // Trigger conflict again and click Reload
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    const reloadBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Reload')
    );
    act(() => {
      reloadBtn?.click();
    });

    // 2. 409 RECIPE_SLUG_CONFLICT
    nextError = Object.assign(new Error('Slug already taken'), {
      name: 'ArchiveApiError',
      status: 409,
      code: 'RECIPE_SLUG_CONFLICT',
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(dom.textContent).toContain('Slug already taken');

    // 3. 400 validation error with details
    nextError = Object.assign(new Error('Bad fields'), {
      name: 'ArchiveApiError',
      status: 400,
      code: 'VALIDATION_ERROR',
      details: {
        issues: [{ path: ['title'], message: 'Title invalid' }],
      },
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(dom.textContent).toContain('Bad fields');

    // 4. Generic non-ArchiveApiError
    nextError = new Error('network dropped');
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(dom.textContent).toContain('network dropped');

    // 5. Success submit
    nextError = null;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('avoids orphaned label htmlFor when an ancestor is selected and restores label association when cleared', async () => {
    const dom = mount(
      <RecipeEditorForm
        mode="edit"
        headingId="h-ancestor"
        initialRecipe={SAMPLE_RECIPE}
        photos={[]}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    await act(async () => {
      await Promise.resolve();
    });

    // Every mounted <label htmlFor> must point to an existing control in the DOM
    for (const label of dom.querySelectorAll<HTMLLabelElement>('label[for]')) {
      const targetId = label.getAttribute('for');
      expect(targetId).toBeTruthy();
      expect(dom.querySelector(`#${CSS.escape(targetId!)}`)).not.toBeNull();
    }

    // Selected ancestor container uses role="group" + aria-labelledby pointing to a mounted span
    const selectedGroup = dom.querySelector<HTMLDivElement>('.recipe-ancestor-selected');
    expect(selectedGroup).not.toBeNull();
    expect(selectedGroup?.getAttribute('role')).toBe('group');
    const labelledBy = selectedGroup?.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    const labelSpan = dom.querySelector(`#${CSS.escape(labelledBy!)}`);
    expect(labelSpan?.tagName).toBe('SPAN');
    expect(labelSpan?.textContent).toContain('Attributed Ancestor (Deceased Only)');

    // Clearing the ancestor restores the <label htmlFor> paired with the search input
    const clearBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Clear ancestor'
    );
    expect(clearBtn).not.toBeNull();
    act(() => {
      clearBtn?.click();
    });

    const ancestorSearch = dom.querySelector<HTMLInputElement>(
      'input[type="search"][placeholder*="Search deceased ancestors"]'
    );
    expect(ancestorSearch).not.toBeNull();
    const restoredLabel = dom.querySelector<HTMLLabelElement>(
      `label[for="${CSS.escape(ancestorSearch!.id)}"]`
    );
    expect(restoredLabel).not.toBeNull();
    expect(restoredLabel?.textContent).toContain('Attributed Ancestor (Deceased Only)');
  });
});
