/** @vitest-environment jsdom */
import type {
  ArchiveBundle,
  DocumentaryStory,
  KinloomSiteConfig,
  MapStory,
  ScrollStory,
} from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStaticRecipesClient } from '../adapters/recipesClient.js';
import { STATIC_READONLY_CAPABILITIES } from '../adapters/staticDemoDataSource.js';
import { createStaticStoriesClient } from '../adapters/storiesClient.js';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { KinloomApp } from '../KinloomApp.js';
import { buildStoryIndexSearchParams, parseStoryIndexParam } from '../lib/storiesModel.js';
import { TreePage } from '../pages/TreePage.js';
import { applyTreeFocusPlan, isUrlSerializableFocusPerson } from '../pages/tree/treeFocusEffects.js';
import { buildNextTreeSearchParams, readInitialTreePreferences } from '../pages/tree/treePageHelpers.js';
import { createRecipesUiPlugin } from '../plugins/recipesPlugin.js';
import { StoriesPluginProvider } from '../plugins/stories/StoriesContext.js';
import { StoryPlayerPage } from '../plugins/stories/StoryPlayerPage.js';
import { createStoriesUiPlugin } from '../plugins/storiesPlugin.js';
import { WikiActionBar } from './wiki/WikiActionBar.js';

vi.mock('maplibre-gl', () => {
  class MockMap {
    on(): this {
      return this;
    }
    off(): this {
      return this;
    }
    remove(): void {}
    resize(): void {}
    addControl(): this {
      return this;
    }
    getCanvas(): HTMLCanvasElement {
      return document.createElement('canvas');
    }
    isStyleLoaded(): boolean {
      return false;
    }
    getSource(): undefined {
      return undefined;
    }
    getLayer(): undefined {
      return undefined;
    }
    fitBounds(): void {}
    easeTo(): void {}
    zoomIn(): void {}
    zoomOut(): void {}
  }
  const setWorkerUrl = vi.fn();
  const setWorkerCount = vi.fn();
  const setMaxParallelImageRequests = vi.fn();
  return {
    default: {
      Map: MockMap,
      AttributionControl: class {},
      NavigationControl: class {},
      setWorkerUrl,
      setWorkerCount,
      setMaxParallelImageRequests,
    },
    Map: MockMap,
    AttributionControl: class {},
    NavigationControl: class {},
    setWorkerUrl,
    setWorkerCount,
    setMaxParallelImageRequests,
  };
});

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Synthetic Share Test Archive',
    familyName: 'Alder Family',
    gedcomSourceName: 'SHARE_DISCOVERY_TEST',
  },
  branches: [
    {
      id: 'alder_line',
      label: 'Alder Line',
      surnames: ['Alder'],
      lineageGroups: ['ancestor', 'pivot_ancestor', 'descendant'],
      supportsDirectMode: true,
    },
    {
      id: 'mercer_line',
      label: 'Mercer Line',
      surnames: ['Mercer'],
      lineageGroups: ['ancestor'],
      supportsDirectMode: false,
    },
  ],
});

const { bundle: STATIC_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  people: [
    {
      id: 'per_elias',
      slug: 'elias-alder',
      full_name: 'Elias Alder',
      given_name: 'Elias',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      branch: 'alder_line',
      birth_edtf: '1820-04-12',
      death_edtf: '1892-11-03',
      portrait_url: null,
    },
    {
      id: 'per_clara',
      slug: 'clara-mercer',
      full_name: 'Clara Mercer',
      given_name: 'Clara',
      surname: 'Mercer',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'mercer_line',
      birth_edtf: '1824-07-08',
      death_edtf: '1899-02-19',
      portrait_url: null,
    },
    {
      id: 'per_sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: [],
      sex: 'U',
      is_living: true,
      lineage_group: 'descendant',
      branch: 'alder_line',
      birth_edtf: '',
      death_edtf: '',
      portrait_url: null,
    },
  ],
  places: [
    {
      id: 'plc_harbor',
      slug: 'harbor-town-maine',
      name: 'Harbor Town',
      full_name: 'Harbor Town, Maine, USA',
      place_type: 'town',
      parent_id: null,
      lat: 43.66,
      lng: -70.25,
    },
  ],
  events: [
    {
      id: 'evt_census_1860',
      scope: 'family',
      event_kind: 'point_event',
      category: 'census',
      title: '1860 Census in Harbor Town',
      edtf_date: '1860-06-01',
      place_id: 'plc_harbor',
      participants: [
        { person_id: 'per_elias', role: 'head' },
        { person_id: 'per_clara', role: 'spouse' },
      ],
      sources: [{ source_id: 'src_census_1860', confidence: 'high', citation_detail: 'p. 12' }],
      summary: 'Recorded together in Harbor Town.',
    },
  ],
  sources: [
    {
      id: 'src_census_1860',
      source_type: 'census',
      citation: 'Harbor Town Census, 1860, p. 12',
    },
  ],
  kinship: [
    {
      from: 'per_elias',
      to: 'per_clara',
      relation: 'spouse',
    },
    {
      from: 'per_elias',
      to: 'per_sidney',
      relation: 'parent',
    },
  ],
});

const DOC_STORY: DocumentaryStory = {
  schemaVersion: 1,
  id: 'story-doc',
  slug: 'harbor-chronicle',
  format: 'documentary',
  title: 'Harbor Town Chronicle',
  summary: 'Four beats across Harbor Town.',
  personId: 'per_elias',
  aspectRatio: '16:9',
  citations: [],
  beats: [
    {
      id: 'b1',
      title: 'Beat One',
      narration: 'First beat.',
      caption: 'Cap 1',
      startMs: 0,
      durationMs: 4000,
      citationIds: [],
    },
    {
      id: 'b2',
      title: 'Beat Two',
      narration: 'Second beat.',
      caption: 'Cap 2',
      startMs: 4000,
      durationMs: 4000,
      citationIds: [],
    },
    {
      id: 'b3',
      title: 'Beat Three',
      narration: 'Third beat.',
      caption: 'Cap 3',
      startMs: 8000,
      durationMs: 4000,
      citationIds: [],
    },
    {
      id: 'b4',
      title: 'Beat Four',
      narration: 'Fourth beat.',
      caption: 'Cap 4',
      startMs: 12000,
      durationMs: 4000,
      citationIds: [],
    },
  ],
};

const SCROLL_STORY: ScrollStory = {
  schemaVersion: 1,
  id: 'story-scroll',
  slug: 'harbor-chapters',
  format: 'scroll',
  title: 'Harbor Chapters',
  summary: 'Three scroll chapters.',
  personId: 'per_elias',
  citations: [],
  beats: [
    {
      id: 's1',
      key: 'ch-1',
      title: 'Chapter One',
      body: 'Opening chapter.',
      caption: 'Ch 1',
      citationIds: [],
    },
    {
      id: 's2',
      key: 'ch-2',
      title: 'Chapter Two',
      body: 'Second chapter.',
      caption: 'Ch 2',
      citationIds: [],
    },
    {
      id: 's3',
      key: 'ch-3',
      title: 'Chapter Three',
      body: 'Third chapter.',
      caption: 'Ch 3',
      citationIds: [],
    },
  ],
};

const MAP_STORY: MapStory = {
  schemaVersion: 1,
  id: 'story-map',
  slug: 'harbor-journey',
  format: 'map',
  title: 'Harbor Journey',
  summary: 'Four chronological stops.',
  personId: 'per_elias',
  citations: [],
  beats: [
    {
      id: 'm1',
      title: 'Stop One',
      date: '1840',
      year: 1840,
      placeLabel: 'Harbor Town',
      coordinates: { lat: 43.6, lng: -70.2 },
      narrative: 'First stop.',
      caption: 'Stop 1',
      citationIds: [],
    },
    {
      id: 'm2',
      title: 'Stop Two',
      date: '1850',
      year: 1850,
      placeLabel: 'Portland',
      coordinates: { lat: 43.7, lng: -70.3 },
      narrative: 'Second stop.',
      caption: 'Stop 2',
      citationIds: [],
    },
    {
      id: 'm3',
      title: 'Stop Three',
      date: '1860',
      year: 1860,
      placeLabel: 'Bath',
      coordinates: { lat: 43.9, lng: -69.8 },
      narrative: 'Third stop.',
      caption: 'Stop 3',
      citationIds: [],
    },
    {
      id: 'm4',
      title: 'Stop Four',
      date: '1870',
      year: 1870,
      placeLabel: 'Camden',
      coordinates: { lat: 44.2, lng: -69.1 },
      narrative: 'Fourth stop.',
      caption: 'Stop 4',
      citationIds: [],
    },
  ],
};

const DOC_STORY_B: DocumentaryStory = {
  schemaVersion: 1,
  id: 'story-doc-b',
  slug: 'harbor-epilogue',
  format: 'documentary',
  title: 'Harbor Epilogue',
  summary: 'Two beats closing the chronicle.',
  personId: 'per_clara',
  aspectRatio: '16:9',
  citations: [],
  beats: [
    {
      id: 'eb1',
      title: 'Epilogue One',
      narration: 'First epilogue beat.',
      caption: 'Ep 1',
      startMs: 0,
      durationMs: 4000,
      citationIds: [],
    },
    {
      id: 'eb2',
      title: 'Epilogue Two',
      narration: 'Second epilogue beat.',
      caption: 'Ep 2',
      startMs: 4000,
      durationMs: 4000,
      citationIds: [],
    },
  ],
};

const STATIC_STORIES_CLIENT = createStaticStoriesClient({
  stories: [DOC_STORY, DOC_STORY_B, SCROLL_STORY, MAP_STORY],
});

const STORIES_PLUGIN = createStoriesUiPlugin({
  client: STATIC_STORIES_CLIENT,
});

const RECIPES_PLUGIN = createRecipesUiPlugin({
  client: createStaticRecipesClient({
    recipes: [
      {
        id: 'rec_1',
        slug: 'maple-oat-cakes',
        title: 'Maple Oat Cakes',
        summary: 'Sunday skillet favorite',
        story_md: 'Passed down in Harbor Town.',
        ingredients: [{ id: 'ing_1', group: '', item: 'rolled oats', quantity: '2', unit: 'cups', note: '' }],
        steps: [{ id: 'stp_1', instruction: 'Griddle until golden.', note: '' }],
        prep_minutes: 15,
        cook_minutes: 20,
        servings: '6 servings',
        course: 'breakfast',
        tags: ['breakfast'],
        provenance_note: 'Copied from Harbor Town notebook.',
        source_era: '1880s',
        attributed_person_id: 'per_clara',
        attributed_person: { id: 'per_clara', slug: 'clara-mercer', full_name: 'Clara Mercer' },
        cover_photo_id: null,
        cover_photo_url: null,
        star_count: 2,
        viewer_has_starred: false,
        comment_count: 0,
        version: 1,
        created_by_name: 'Alex Garcia',
        updated_by_name: 'Alex Garcia',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
    ],
  }),
});

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

async function waitForCondition(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for UI condition.`);
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
}

async function waitForShareButton(container: HTMLElement): Promise<HTMLElement> {
  await waitForCondition(() => container.querySelector('[data-testid="share-page-btn"]') !== null);
  const el = container.querySelector<HTMLElement>('[data-testid="share-page-btn"]');
  if (!el) {
    throw new Error('Expected share-page-btn to be mounted');
  }
  return el;
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
}

let latestObservedSearch = '';

const SearchLocationProbe = (): null => {
  const loc = useLocation();
  useEffect(() => {
    latestObservedSearch = loc.search;
  }, [loc.search]);
  return null;
};

interface RouterProbeState {
  pathname: string;
  search: string;
  navigate: ReturnType<typeof useNavigate> | null;
}

const RouterStateProbe: React.FC<{ readonly state: RouterProbeState }> = ({ state }) => {
  const loc = useLocation();
  const nav = useNavigate();
  useEffect(() => {
    state.pathname = loc.pathname;
    state.search = loc.search;
    state.navigate = nav;
  }, [state, loc.pathname, loc.search, nav]);
  return null;
};

function mountApp(
  initialEntries: string[],
  bundleOverride: ArchiveBundle = STATIC_BUNDLE
): {
  container: HTMLDivElement;
  getSearch: () => string;
  unmount: () => void;
} {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  latestObservedSearch = '';

  act(() => {
    root.render(
      <KinloomApp
        siteConfig={SITE_CONFIG}
        initialBundle={bundleOverride}
        initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
        capabilities={STATIC_READONLY_CAPABILITIES}
        plugins={[
          STORIES_PLUGIN,
          RECIPES_PLUGIN,
          {
            id: 'location-probe',
            name: 'Location Probe',
            slots: {
              evidenceExtra: SearchLocationProbe,
            },
          },
        ]}
        initialEntries={initialEntries}
      />
    );
  });

  const unmount = (): void => {
    act(() => {
      root.unmount();
    });
    container.remove();
  };
  cleanups.push(unmount);

  return { container, getSearch: () => latestObservedSearch, unmount };
}

describe('Tree URL preference helpers (branch and focus)', () => {
  it('parses branch and focus query parameters with clean defaults', () => {
    expect(readInitialTreePreferences(new URLSearchParams(''), 1280)).toMatchObject({
      branchFilter: 'all',
      focusSlug: null,
    });
    expect(
      readInitialTreePreferences(new URLSearchParams('branch=mercer_line&focus=clara-mercer'), 1280)
    ).toMatchObject({
      branchFilter: 'mercer_line',
      focusSlug: 'clara-mercer',
    });
    expect(readInitialTreePreferences(new URLSearchParams('branch=   &focus='), 1280)).toMatchObject({
      branchFilter: 'all',
      focusSlug: null,
    });
  });

  it('serializes branch and focus and omits defaults (branch=all, focus=null)', () => {
    const withBoth = buildNextTreeSearchParams(
      new URLSearchParams('surface=diagram'),
      { branch: 'alder_line', focusSlug: 'elias-alder' },
      1280
    );
    expect(withBoth.get('branch')).toBe('alder_line');
    expect(withBoth.get('focus')).toBe('elias-alder');

    const cleared = buildNextTreeSearchParams(withBoth, { branch: 'all', focusSlug: null }, 1280);
    expect(cleared.has('branch')).toBe(false);
    expect(cleared.has('focus')).toBe(false);
    expect(cleared.get('surface')).toBe('diagram');
  });
});

describe('Story URL index helpers (beat and stop)', () => {
  it('parses 1-based query parameters into clamped 0-based indices', () => {
    expect(parseStoryIndexParam(null, 4)).toBe(0);
    expect(parseStoryIndexParam('', 4)).toBe(0);
    expect(parseStoryIndexParam('abc', 4)).toBe(0);
    expect(parseStoryIndexParam('0', 4)).toBe(0);
    expect(parseStoryIndexParam('-2', 4)).toBe(0);
    expect(parseStoryIndexParam('1', 4)).toBe(0);
    expect(parseStoryIndexParam('3', 4)).toBe(2);
    expect(parseStoryIndexParam('99', 4)).toBe(3);
    expect(parseStoryIndexParam('2', 0)).toBe(0);
  });

  it('serializes 1-based story index and omits parameter at index 0', () => {
    const beat3 = buildStoryIndexSearchParams(new URLSearchParams('foo=bar'), 'beat', 2);
    expect(beat3.toString()).toBe('foo=bar&beat=3');

    const beat0 = buildStoryIndexSearchParams(beat3, 'beat', 0);
    expect(beat0.toString()).toBe('foo=bar');

    const stop4 = buildStoryIndexSearchParams(new URLSearchParams(''), 'stop', 3);
    expect(stop4.toString()).toBe('stop=4');

    const stop0 = buildStoryIndexSearchParams(stop4, 'stop', 0);
    expect(stop0.toString()).toBe('');
  });
});

describe('SharePageButton static-archive visibility across all nine discovery views', () => {
  it('renders SharePageButton in WikiActionBar on STATIC_READONLY_CAPABILITIES while hiding contributor controls', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => {
        root.unmount();
      });
      container.remove();
    });

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/person/elias-alder']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={STATIC_BUNDLE}
            capabilities={STATIC_READONLY_CAPABILITIES}
          >
            <WikiActionBar
              activeTab="read"
              onSelectTab={() => {}}
              entityLabel="Elias Alder"
              isLiving={false}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    const shareBtn = container.querySelector('[data-testid="share-page-btn"]');
    expect(shareBtn).not.toBeNull();
    expect(shareBtn?.getAttribute('aria-label')).toBe('Share Elias Alder');
    expect(container.textContent).not.toContain('Edit Page');
    expect(container.textContent).not.toContain('Add Photo');
    expect(container.textContent).not.toContain('Family Notes');
    expect(container.textContent).not.toContain('History');
  });

  it('uses top-bar share on PersonPage (deceased + living privacy, no duplicate header Share) and renders SharePageButton on PlacePage on static archives', async () => {
    const personView = mountApp(['/person/elias-alder']);
    await waitForCondition(
      () =>
        personView.container.querySelector('h1')?.textContent?.includes('Elias Alder') === true &&
        personView.container.querySelector('[data-testid="topbar-share-desktop-btn"]') !== null
    );
    expect(personView.container.querySelector('[data-testid="share-page-btn"]')).toBeNull();
    const personTopBarShare = personView.container.querySelector<HTMLElement>(
      '[data-testid="topbar-share-desktop-btn"]'
    );
    expect(personTopBarShare?.getAttribute('aria-label')).toBe('Share this page');
    expect(personView.container.textContent).not.toContain('Edit Page');
    expect(personView.container.textContent).not.toContain('History');
    personView.unmount();

    const livingView = mountApp(['/person/sidney-jones']);
    await waitForCondition(
      () =>
        livingView.container.querySelector('h1')?.textContent?.includes('Living') === true &&
        livingView.container.querySelector('[data-testid="topbar-share-desktop-btn"]') !== null
    );
    expect(livingView.container.querySelector('[data-testid="share-page-btn"]')).toBeNull();
    const livingTopBarShare = livingView.container.querySelector<HTMLElement>(
      '[data-testid="topbar-share-desktop-btn"]'
    );
    expect(livingTopBarShare?.getAttribute('aria-label')).toBe('Share this page');
    expect(livingTopBarShare?.getAttribute('aria-label')).not.toContain('Sidney');
    livingView.unmount();

    const placeView = mountApp(['/place/harbor-town-maine']);
    const placeShare = await waitForShareButton(placeView.container);
    expect(placeShare.getAttribute('aria-label')).toBe('Share Harbor Town, Maine, USA');
    expect(placeView.container.textContent).not.toContain('Edit Page');
    placeView.unmount();
  });

  it('renders SharePageButton on RecipeDetailPage, MapPage, KinshipPage, and uses top-bar share on TimePage and EvidencePage', async () => {
    const kinshipView = mountApp(['/kinship?from=elias-alder&to=clara-mercer']);
    const kinshipShare = await waitForShareButton(kinshipView.container);
    expect(kinshipShare.textContent).toContain('Share Discovery');
    expect(kinshipShare.getAttribute('aria-label')).toContain('Share Discovery:');
    expect(kinshipShare.getAttribute('aria-label')).toContain('Elias Alder');
    const kinshipTopBarShare = kinshipView.container.querySelector<HTMLElement>(
      '[data-testid="topbar-share-desktop-btn"]'
    );
    expect(kinshipTopBarShare?.getAttribute('aria-label')).toBe('Share this page');
    kinshipView.unmount();

    const privateLivingBundle: ArchiveBundle = {
      ...STATIC_BUNDLE,
      meta: { ...STATIC_BUNDLE.meta, build_mode: 'private' },
      people: STATIC_BUNDLE.people.map((p) =>
        p.id === 'per_sidney' ? { ...p, full_name: 'Sidney Jones', is_living: true } : p
      ),
    };
    const livingKinshipView = mountApp(['/kinship?from=elias-alder&to=sidney-jones'], privateLivingBundle);
    await waitForCondition(
      () => livingKinshipView.container.querySelector('section[class*="kinship-banner"]') !== null
    );
    const livingKinshipShare = livingKinshipView.container.querySelector<HTMLElement>(
      '[data-testid="share-page-btn"]'
    );
    expect(livingKinshipShare).not.toBeNull();
    expect(livingKinshipShare?.getAttribute('aria-label')).toBe('Share Discovery');
    expect(livingKinshipShare?.getAttribute('aria-label')).not.toContain('Sidney');
    expect(livingKinshipView.container.querySelector('[data-testid="topbar-share-desktop-btn"]')).toBeNull();
    livingKinshipView.unmount();

    const recipeView = mountApp(['/recipes/maple-oat-cakes']);
    const recipeShare = await waitForShareButton(recipeView.container);
    expect(recipeShare.getAttribute('aria-label')).toBe('Share Maple Oat Cakes');
    recipeView.unmount();

    const mapView = mountApp(['/map']);
    const mapShare = await waitForShareButton(mapView.container);
    expect(mapShare.getAttribute('aria-label')).toContain('Migration Map');
    mapView.unmount();

    const timeView = mountApp(['/time?year=1860']);
    await flushUi();
    expect(timeView.container.querySelector('[data-testid="share-page-btn"]')).toBeNull();
    const timeTopBarShare = timeView.container.querySelector<HTMLButtonElement>(
      '[data-testid="topbar-share-desktop-btn"]'
    );
    expect(timeTopBarShare?.getAttribute('aria-label')).toBe('Share this page');
    timeView.unmount();

    const evidenceView = mountApp(['/evidence?tab=citations']);
    await flushUi();
    expect(evidenceView.container.querySelector('[data-testid="share-page-btn"]')).toBeNull();
    const evidenceTopBarShare = evidenceView.container.querySelector<HTMLButtonElement>(
      '[data-testid="topbar-share-desktop-btn"]'
    );
    expect(evidenceTopBarShare?.getAttribute('aria-label')).toBe('Share this page');
    evidenceView.unmount();
  });

  it('syncs TreePage branch and focus to URL, restores on reload, and respects living-person privacy', async () => {
    const view = mountApp(['/tree?surface=diagram&branch=alder_line&focus=elias-alder']);
    const treeShare = await waitForShareButton(view.container);
    expect(treeShare.getAttribute('aria-label')).toContain('Elias Alder');

    const branchSelect = view.container.querySelector(
      'select[aria-label*="branch" i]'
    ) as HTMLSelectElement | null;
    expect(branchSelect?.value).toBe('alder_line');
    expect(view.container.querySelector('main')?.getAttribute('data-has-selection')).toBe('true');

    // Clicking the living person node must suppress their name in SharePageButton
    const livingNode = view.container.querySelector('g[data-person-id="per_sidney"]');
    if (livingNode) {
      act(() => {
        livingNode.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      await flushUi();
      const updatedShare = view.container.querySelector('[data-testid="share-page-btn"]');
      expect(updatedShare?.getAttribute('aria-label')).toBe('Share this page');
    }
    view.unmount();
  });

  it('syncs Documentary, Scroll, and MapJourney story positions to URL and restores on reload', async () => {
    // Documentary story: navigate to beat 3, then reload at ?beat=3
    const docView = mountApp(['/stories/harbor-chronicle']);
    await flushUi();
    const docShare = docView.container.querySelector('[data-testid="share-page-btn"]');
    expect(docShare?.getAttribute('aria-label')).toBe('Share Harbor Town Chronicle');
    const nextBeatBtn = Array.from(docView.container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Next' || b.getAttribute('aria-label')?.includes('Next')
    );
    if (nextBeatBtn) {
      act(() => {
        nextBeatBtn.click();
      });
      await flushUi();
      act(() => {
        nextBeatBtn.click();
      });
      await flushUi();
      expect(docView.container.textContent).toContain('Beat Three');
    }
    docView.unmount();

    const docReload = mountApp(['/stories/harbor-chronicle?beat=3']);
    await flushUi();
    expect(docReload.container.textContent).toContain('Beat Three');
    docReload.unmount();

    // Scroll story: focus chapter 2 and reload at ?beat=2
    const scrollView = mountApp(['/stories/harbor-chapters']);
    await flushUi();
    const focusBtns = Array.from(scrollView.container.querySelectorAll('button')).filter(
      (b) => b.textContent?.trim() === 'Focus'
    );
    if (focusBtns[0]) {
      act(() => {
        focusBtns[0]?.click();
      });
      await flushUi();
      expect(scrollView.container.textContent).toContain('Active Chapter · 2\u00A0/\u00A03');
    }
    scrollView.unmount();

    const scrollReload = mountApp(['/stories/harbor-chapters?beat=2']);
    await flushUi();
    expect(scrollReload.container.textContent).toContain('Active Chapter · 2\u00A0/\u00A03');
    scrollReload.unmount();

    // Map story: click stop 4 (1870) and reload at ?stop=4
    const mapView = mountApp(['/stories/harbor-journey']);
    await flushUi();
    const stop1870Btn = Array.from(mapView.container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '1870'
    );
    expect(stop1870Btn).toBeDefined();
    act(() => {
      stop1870Btn?.click();
    });
    await flushUi();
    expect(mapView.container.textContent).toContain('Stop 4\u00A0/\u00A04');
    mapView.unmount();

    const mapReload = mountApp(['/stories/harbor-journey?stop=4']);
    await flushUi();
    expect(mapReload.container.textContent).toContain('Stop 4\u00A0/\u00A04');
    expect(mapReload.container.textContent).toContain('Stop Four');
    mapReload.unmount();
  });

  it('syncs external story URL changes without clobbering and isolates state across stories', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => {
        root.unmount();
      });
      container.remove();
    });

    const routerState: RouterProbeState = { pathname: '', search: '', navigate: null };

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/stories/harbor-chronicle?beat=3']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={STATIC_BUNDLE}
            capabilities={STATIC_READONLY_CAPABILITIES}
          >
            <StoriesPluginProvider
              client={STATIC_STORIES_CLIENT}
              basePath="/stories"
              pageTitle="Specialty Stories"
              pageDescription="Test stories"
            >
              <RouterStateProbe state={routerState} />
              <Routes>
                <Route path="/stories/:slug" element={<StoryPlayerPage />} />
              </Routes>
            </StoriesPluginProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    await waitForCondition(() => container.textContent?.includes('Beat Three') ?? false);
    expect(routerState.search).toBe('?beat=3');

    // External navigation on the same story (e.g. Back/Forward or deep link) must not be clobbered
    act(() => {
      routerState.navigate?.('/stories/harbor-chronicle?beat=2');
    });
    await flushUi();
    expect(routerState.search).toBe('?beat=2');
    expect(container.textContent).toContain('Beat Two');

    // Navigating from Story A (?beat=2) to Story B must reset player state and not write ?beat=2 onto Story B
    act(() => {
      routerState.navigate?.('/stories/harbor-epilogue');
    });
    await waitForCondition(() => container.textContent?.includes('Epilogue One') ?? false);
    await flushUi();
    expect(routerState.pathname).toBe('/stories/harbor-epilogue');
    expect(routerState.search).toBe('');
    expect(container.textContent).toContain('Epilogue One');

    // Map story external ?stop= navigation must update stop without clobbering URL
    act(() => {
      routerState.navigate?.('/stories/harbor-journey?stop=4');
    });
    await waitForCondition(() => container.textContent?.includes('Stop Four') ?? false);
    expect(routerState.search).toBe('?stop=4');

    act(() => {
      routerState.navigate?.('/stories/harbor-journey?stop=2');
    });
    await flushUi();
    expect(routerState.search).toBe('?stop=2');
    expect(container.textContent).toContain('Stop Two');

    // Scroll story external ?beat= navigation must update active chapter without clobbering URL
    act(() => {
      routerState.navigate?.('/stories/harbor-chapters?beat=3');
    });
    await waitForCondition(
      () => container.textContent?.includes('Active Chapter · 3\u00A0/\u00A03') ?? false
    );
    expect(routerState.search).toBe('?beat=3');

    act(() => {
      routerState.navigate?.('/stories/harbor-chapters?beat=1');
    });
    await flushUi();
    expect(routerState.search).toBe('?beat=1');
    expect(container.textContent).toContain('Active Chapter · 1\u00A0/\u00A03');
  });

  it('clears stale ?focus= when selecting a redacted or private living person on TreePage', async () => {
    const deceasedPerson = STATIC_BUNDLE.people.find((p) => p.id === 'per_elias');
    const redactedLivingPerson = STATIC_BUNDLE.people.find((p) => p.id === 'per_sidney');
    expect(deceasedPerson).toBeDefined();
    expect(redactedLivingPerson).toBeDefined();

    // 1. Unit check: isUrlSerializableFocusPerson and applyTreeFocusPlan clear focusSlug for redacted & living people
    expect(deceasedPerson && isUrlSerializableFocusPerson(deceasedPerson)).toBe(true);
    expect(redactedLivingPerson && isUrlSerializableFocusPerson(redactedLivingPerson)).toBe(false);
    const namedLivingPerson = redactedLivingPerson
      ? { ...redactedLivingPerson, full_name: 'Sidney Jones', slug: 'sidney-jones', is_living: true }
      : undefined;
    expect(namedLivingPerson && isUrlSerializableFocusPerson(namedLivingPerson)).toBe(false);

    if (redactedLivingPerson) {
      const commitSpy = vi.fn();
      applyTreeFocusPlan({
        person: redactedLivingPerson,
        model: {
          effectiveMode: 'full',
          peopleById: new Map(),
          genByPersonId: new Map(),
          generations: [],
          unions: [],
          edges: [],
          totalVisibleCount: 0,
          pivotPersonId: null,
          anchorPersonId: null,
        } as unknown as Parameters<typeof applyTreeFocusPlan>[0]['model'],
        branchFilter: 'alder_line',
        defaultBranchId: 'alder_line',
        mode: 'full',
        maxGenerations: null,
        setBranchFilter: vi.fn(),
        setMode: vi.fn(),
        setMaxGenerations: vi.fn(),
        commitTreeSearchParams: commitSpy,
        setExpandedUnionIds: vi.fn(),
      });
      expect(commitSpy).toHaveBeenCalledWith(expect.objectContaining({ focusSlug: null }));
    }

    // 2. Private archive mode on TreePage: clicking a named living person clears stale ?focus=elias-alder
    // and never writes ?focus=sidney-jones into the URL
    const privateLivingBundle: ArchiveBundle = {
      ...STATIC_BUNDLE,
      meta: { ...STATIC_BUNDLE.meta, build_mode: 'private' },
      people: STATIC_BUNDLE.people.map((p) =>
        p.id === 'per_sidney' ? { ...p, full_name: 'Sidney Jones', slug: 'sidney-jones', is_living: true } : p
      ),
    };
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => {
        root.unmount();
      });
      container.remove();
    });
    const treeRouterState: RouterProbeState = { pathname: '', search: '', navigate: null };
    act(() => {
      root.render(
        <MemoryRouter
          initialEntries={['/tree?surface=diagram&mode=full&branch=alder_line&focus=elias-alder']}
        >
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={privateLivingBundle}
            capabilities={STATIC_READONLY_CAPABILITIES}
          >
            <RouterStateProbe state={treeRouterState} />
            <TreePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    await waitForShareButton(container);
    expect(treeRouterState.search).toContain('focus=elias-alder');

    const privateLivingNode = container.querySelector('g[data-person-id="per_sidney"]');
    expect(privateLivingNode).not.toBeNull();
    act(() => {
      privateLivingNode?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushUi();
    expect(treeRouterState.search).not.toContain('focus=');
    expect(treeRouterState.search).not.toContain('sidney-jones');
    expect(container.querySelector('main')?.getAttribute('data-has-selection')).toBe('true');
    expect(container.querySelector('[data-testid="share-page-btn"]')?.getAttribute('aria-label')).toBe(
      'Share this page'
    );
  });
});
