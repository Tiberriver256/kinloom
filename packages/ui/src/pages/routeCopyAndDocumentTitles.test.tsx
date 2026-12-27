/** @vitest-environment jsdom */
import { compileArchive, type KinloomSiteConfig, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import type { OpenFinanceClient } from '../adapters/openFinanceClient.js';
import { KinloomApp } from '../KinloomApp.js';
import { buildCoreOnboardingSteps } from '../lib/onboardingModel.js';
import {
  buildUiOpenFinanceSummaryFromConfig,
  normalizeUiOpenFinanceConfig,
} from '../lib/openFinanceModel.js';
import { KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import { createOpenFinancePlugin } from '../plugins/openFinancePlugin.js';
import { createRecipesUiPlugin } from '../plugins/recipesPlugin.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Shell Archive',
    familyName: 'Alder',
    description: 'Synthetic test archive for route copy and document title parity.',
    gedcomSourceName: 'ROUTE_COPY_TITLE_TEST',
  },
});

const { bundle: sampleBundle } = compileArchive({
  siteConfig,
  mode: 'public',
  people: [
    {
      id: 'p_sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1850',
      death_edtf: '1920',
      portrait_url: null,
    },
  ],
  places: [
    {
      id: 'pl_springfield',
      slug: 'springfield',
      name: 'Springfield',
      full_name: 'Springfield, Illinois',
      place_type: 'town',
      parent_id: null,
      lat: 39.78,
      lng: -89.65,
    },
  ],
  events: [
    {
      id: 'ev_1880',
      title: '1880 Census Residence',
      summary: 'Recorded in Springfield in 1880.',
      scope: 'personal',
      event_kind: 'residence_anchor',
      edtf_date: '1880',
      place_id: 'pl_springfield',
      participants: [{ person_id: 'p_sidney', role: 'primary' }],
      sources: [],
    },
    {
      id: 'ev_1890',
      title: '1890 Homestead Notice',
      summary: 'Recorded in Springfield in 1890.',
      scope: 'personal',
      event_kind: 'residence_anchor',
      edtf_date: '1890',
      place_id: 'pl_springfield',
      participants: [{ person_id: 'p_sidney', role: 'primary' }],
      sources: [],
    },
  ],
  sources: [],
  kinship: [],
});

async function waitForCondition(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for route condition.`);
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
}

describe('Route copy, headings, and per-page document titles', () => {
  afterEach(() => {
    document.title = '';
  });

  it('sets Historical Snapshot year title and Alive in lead copy on /time without flashing Time', async () => {
    const titleHistory: string[] = [];
    const titleDescriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'title');
    Object.defineProperty(document, 'title', {
      configurable: true,
      get: () => titleDescriptor?.get?.call(document) ?? '',
      set: (value: string) => {
        titleHistory.push(value);
        titleDescriptor?.set?.call(document, value);
      },
    });

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={siteConfig}
            initialBundle={sampleBundle}
            initialEntries={['/time?year=1880']}
          />
        );
      });

      await waitForCondition(
        () =>
          container.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim() ===
          'Historical Snapshot 1880'
      );

      expect(KINLOOM_VOCABULARY.nav.time).toBe('Time');
      expect(KINLOOM_VOCABULARY.time.heading).toBe('Historical Snapshot');
      expect(document.title).toBe('Historical Snapshot 1880 — Alder Shell Archive');

      const lead = container.querySelector('p')?.textContent ?? '';
      expect(lead.toLowerCase()).toContain('alive in this year');
      expect(lead.toLowerCase()).not.toContain('living relative');
      expect(titleHistory.some((t) => t === 'Time' || t.startsWith('Time —'))).toBe(false);

      const nextMilestoneButton = container.querySelector<HTMLButtonElement>(
        'button[aria-label^="Next milestone year"]'
      );
      expect(nextMilestoneButton).not.toBeNull();
      const nextYearMatch = nextMilestoneButton?.getAttribute('aria-label')?.match(/\((\d{4})\)/);
      const nextYear = nextYearMatch?.[1];
      expect(nextYear).toBeDefined();
      expect(nextYear).not.toBe('1880');

      await act(async () => {
        nextMilestoneButton?.click();
      });

      await waitForCondition(
        () =>
          container.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim() ===
          `Historical Snapshot ${nextYear}`
      );
      expect(document.title).toBe(`Historical Snapshot ${nextYear} — Alder Shell Archive`);
      expect(titleHistory.some((t) => t === 'Time' || t.startsWith('Time —'))).toBe(false);
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
      if (titleDescriptor) {
        Object.defineProperty(document, 'title', titleDescriptor);
      }
    }
  });

  it('references Revision History in the editor onboarding checklist step', () => {
    const steps = buildCoreOnboardingSteps({
      bundle: sampleBundle,
      siteConfig,
      baseUrl: '/',
      session: { authenticated: true, principal_kind: 'user', role: 'editor', email: 'alex@example.com' },
      capabilities: {
        canEdit: true,
        canUploadMedia: true,
        hasRevisionHistory: true,
        hasTalk: true,
        canManageSite: false,
      },
      role: 'editor',
      completedStepIds: new Set(),
    });

    const reviewChanges = steps.find((step) => step.id === 'core:editor:review-changes');
    expect(reviewChanges).toBeDefined();
    expect(reviewChanges?.description).toContain('Revision History');
    expect(reviewChanges?.description).not.toContain('Recent Changes');
    expect(reviewChanges?.action?.kind).toBe('route');
    if (reviewChanges?.action?.kind === 'route') {
      expect(reviewChanges.action.to).toBe('/changes');
      expect(reviewChanges.action.label).toBe('Open Revision History');
    }
  });

  it('updates document.title to custom summary.page_title on OpenFinanceSupportPage', async () => {
    const mockConfig = normalizeUiOpenFinanceConfig({
      page_title: 'Keep the Archive Running',
      supporter_message: 'Transparent operating costs.',
      visibility: { show_support_page: true },
    });
    const mockSummary = buildUiOpenFinanceSummaryFromConfig(mockConfig, '2026-01-01T00:00:00Z');
    const mockClient: OpenFinanceClient = {
      getPublicSummary: async () => mockSummary,
      getAdminConfig: async () => ({
        plugin_id: 'open-finance',
        enabled: true,
        persistence_available: true,
        config: mockConfig,
        summary: mockSummary,
        updated_at: '2026-01-01T00:00:00Z',
        updated_by: 'steward@example.org',
      }),
      saveAdminConfig: async () => ({
        plugin_id: 'open-finance',
        enabled: true,
        persistence_available: true,
        config: mockConfig,
        summary: mockSummary,
        updated_at: '2026-01-01T00:00:00Z',
        updated_by: 'steward@example.org',
      }),
    };

    const openFinancePlugin = createOpenFinancePlugin({
      client: mockClient,
    });

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={siteConfig}
            initialBundle={sampleBundle}
            plugins={[openFinancePlugin]}
            initialEntries={['/support']}
          />
        );
      });

      await waitForCondition(() => container.querySelector('h1')?.textContent === 'Keep the Archive Running');
      expect(document.title).toBe('Keep the Archive Running — Alder Shell Archive');
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('updates document.title on RecipeEditorPage and aligns Favorite Recipes heading and title', async () => {
    const recipesPlugin = createRecipesUiPlugin({
      staticRecipes: [
        {
          id: 'rec_1',
          slug: 'buttermilk-biscuits',
          title: 'Buttermilk Biscuits',
          summary: 'Flaky heirloom biscuits.',
          course: 'bread',
          servings: '12 biscuits',
          prep_minutes: 15,
          cook_minutes: 12,
          provenance_note: 'Handwritten recipe card.',
          source_era: '1920s',
          attributed_person_id: null,
          attributed_person: null,
          ingredients: [{ id: 'i1', quantity: '2', unit: 'cups', item: 'flour', note: '', group: '' }],
          steps: [{ id: 's1', instruction: 'Bake at 425F.', note: '' }],
          story_md: '',
          tags: ['baking'],
          cover_photo_id: null,
          cover_photo_url: null,
          star_count: 1,
          comment_count: 0,
          viewer_has_starred: true,
          version: 1,
          created_by_name: 'Steward',
          updated_by_name: 'Steward',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
        },
      ],
    });

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <KinloomApp
            key="recipe-edit"
            siteConfig={siteConfig}
            initialBundle={sampleBundle}
            plugins={[recipesPlugin]}
            initialEntries={['/recipes/buttermilk-biscuits/edit']}
          />
        );
      });

      await waitForCondition(() => container.querySelector('h1')?.textContent === 'Edit Buttermilk Biscuits');
      expect(document.title).toBe('Edit Buttermilk Biscuits — Alder Shell Archive');

      await act(async () => {
        root.render(
          <KinloomApp
            key="recipe-favorites"
            siteConfig={siteConfig}
            initialBundle={sampleBundle}
            plugins={[recipesPlugin]}
            initialEntries={['/recipes/favorites']}
          />
        );
      });

      await waitForCondition(() => container.querySelector('h1')?.textContent === 'Favorite Recipes');
      expect(document.title).toBe('Favorite Recipes — Alder Shell Archive');
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });
});
