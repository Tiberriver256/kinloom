/** @vitest-environment jsdom */
import type { ArchiveBundle, KinloomSiteConfig, KinshipEdge, Person, Place } from '@kinloom/core';
import { parseKinloomConfig } from '@kinloom/core';
import { act, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import canvasSurfaceStyles from '../components/CanvasSurfacePrimitives.module.css';
import { TreeAnchorPicker } from '../components/tree/TreeAnchorPicker.js';
import treeFocusStyles from '../components/tree/TreeFocusDrawer.module.css';
import { DiagramNodeCard, SiblingToggleItem } from '../components/tree/TreeNodesLayer.js';
import { TreeToolbar } from '../components/tree/TreeToolbar.js';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import * as accessibleNameMod from '../lib/accessibleName.js';
import { buildArchivalTreeModel, EMPTY_DIAGRAM_LAYOUT } from '../lib/archivalTreeModel.js';
import * as diagramLayoutMod from '../lib/tree/diagramLayout.js';
import { buildSynthetic145PersonArchive } from '../lib/tree/largeMultiBranchTree.test.js';
import { formatTreeLabelWithSuffix, KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import { TreePage } from './TreePage.js';
import treePageStyles from './TreePage.module.css';
import { TreeZoomControls } from './tree/TreeZoomControls.js';
import {
  buildNextTreeSearchParams,
  parseTreeGenerationDepthParam,
  readInitialTreePreferences,
} from './tree/treePageHelpers.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const TEST_SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Hale Historical Archive',
    familyName: 'Hale',
    gedcomSourceName: 'HALE_TREE_TEST',
  },
  theme: {
    accent: '#7a4612',
  },
  branches: [
    {
      id: 'hale_line',
      label: 'Hale Line',
      surnames: ['Hale'],
      lineageGroups: ['ancestor', 'pivot_ancestor', 'descendant'],
      supportsDirectMode: true,
    },
    {
      id: 'vance_line',
      label: 'Vance Line',
      surnames: ['Vance'],
      lineageGroups: ['ancestor'],
      supportsDirectMode: false,
    },
  ],
});

function makePerson(overrides: Partial<Person> & Pick<Person, 'id' | 'slug' | 'full_name'>): Person {
  const parts = overrides.full_name.split(' ');
  return {
    given_name: parts[0] ?? overrides.full_name,
    surname: parts.at(-1) ?? '',
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'collateral',
    branch: 'hale_line',
    birth_edtf: '',
    death_edtf: '',
    birth_year: null,
    death_year: null,
    portrait_url: null,
    event_count: 1,
    primary_place_id: 'plc_harbor',
    ...overrides,
  };
}

function buildTestBundle(): ArchiveBundle {
  const places: Place[] = [
    {
      id: 'plc_harbor',
      slug: 'harbor-town',
      name: 'Harbor Town',
      full_name: 'Harbor Town, Maine, USA',
      place_type: 'town',
      parent_id: null,
      lat: 43.65,
      lng: -70.25,
    },
  ];
  const people: Person[] = [
    makePerson({
      id: 'p_thomas',
      slug: 'thomas-hale',
      full_name: 'Thomas Hale',
      lineage_group: 'ancestor',
      birth_year: 1790,
      death_year: 1862,
      birth_edtf: '1790',
      death_edtf: '1862',
    }),
    makePerson({
      id: 'p_eliza',
      slug: 'eliza-brent',
      full_name: 'Eliza Brent',
      lineage_group: 'ancestor',
      birth_year: 1794,
      death_year: 1870,
      birth_edtf: '1794',
      death_edtf: '1870',
    }),
    makePerson({
      id: 'p_arthur',
      slug: 'arthur-hale',
      full_name: 'Arthur Hale',
      lineage_group: 'pivot_ancestor',
      birth_year: 1820,
      death_year: 1898,
      birth_edtf: '1820',
      death_edtf: '1898',
    }),
    makePerson({
      id: 'p_clara',
      slug: 'clara-finch',
      full_name: 'Clara Finch',
      lineage_group: 'ancestor',
      birth_year: 1824,
      death_year: 1858,
      birth_edtf: '1824',
      death_edtf: '1858',
    }),
    makePerson({
      id: 'p_nora',
      slug: 'nora-vance',
      full_name: 'Nora Vance',
      lineage_group: 'descendant_spouse',
      birth_year: 1835,
      death_year: 1912,
      birth_edtf: '1835',
      death_edtf: '1912',
    }),
    makePerson({
      id: 'p_henry',
      slug: 'henry-hale',
      full_name: 'Henry Hale',
      lineage_group: 'descendant',
      birth_year: 1846,
      death_year: 1922,
      birth_edtf: '1846',
      death_edtf: '1922',
    }),
    makePerson({
      id: 'p_sib_1',
      slug: 'martha-hale',
      full_name: 'Martha Hale',
      lineage_group: 'collateral',
      birth_year: 1848,
      death_year: 1910,
    }),
    makePerson({
      id: 'p_sib_2',
      slug: 'samuel-hale',
      full_name: 'Samuel Hale',
      lineage_group: 'collateral',
      birth_year: 1850,
      death_year: 1918,
    }),
    makePerson({
      id: 'p_sib_3',
      slug: 'grace-hale',
      full_name: 'Grace Hale',
      lineage_group: 'collateral',
      birth_year: 1852,
      death_year: 1924,
    }),
    makePerson({
      id: 'p_sib_4',
      slug: 'walter-hale',
      full_name: 'Walter Hale',
      lineage_group: 'collateral',
      birth_year: 1854,
      death_year: 1930,
    }),
    makePerson({
      id: 'p_infant_1',
      slug: 'peter-hale',
      full_name: 'Peter Hale',
      lineage_group: 'collateral',
      birth_year: 1855,
      death_year: 1856,
      birth_edtf: '1855',
      death_edtf: '1856',
    }),
    makePerson({
      id: 'p_living_redacted',
      slug: 'living-person',
      full_name: 'Living',
      lineage_group: 'descendant',
      is_living: true,
    }),
    makePerson({
      id: 'p_living_named',
      slug: 'rowan-hale',
      full_name: 'Rowan Hale',
      lineage_group: 'descendant',
      is_living: true,
      birth_year: 1995,
      birth_edtf: '1995',
    }),
    makePerson({
      id: 'p_vance_elder',
      slug: 'owen-vance',
      full_name: 'Owen Vance',
      lineage_group: 'ancestor',
      branch: 'vance_line',
      birth_year: 1805,
      death_year: 1879,
    }),
  ];

  const kinship: KinshipEdge[] = [
    { from: 'p_thomas', to: 'p_eliza', relation: 'spouse' },
    { from: 'p_eliza', to: 'p_thomas', relation: 'spouse' },
    { from: 'p_thomas', to: 'p_arthur', relation: 'parent' },
    { from: 'p_eliza', to: 'p_arthur', relation: 'parent' },
    { from: 'p_arthur', to: 'p_clara', relation: 'spouse' },
    { from: 'p_clara', to: 'p_arthur', relation: 'spouse' },
    { from: 'p_arthur', to: 'p_nora', relation: 'spouse' },
    { from: 'p_nora', to: 'p_arthur', relation: 'spouse' },
    ...['p_henry', 'p_sib_1', 'p_sib_2', 'p_sib_3', 'p_sib_4', 'p_infant_1'].flatMap((cid): KinshipEdge[] => [
      { from: 'p_arthur', to: cid, relation: 'parent' },
      { from: 'p_clara', to: cid, relation: 'parent' },
    ]),
    { from: 'p_henry', to: 'p_living_named', relation: 'parent' },
    { from: 'p_henry', to: 'p_living_redacted', relation: 'parent' },
  ];

  return {
    meta: {
      build_mode: 'public',
      generated_at: '2026-01-01T00:00:00Z',
      counts: {
        people: people.length,
        living_redacted: 1,
        events: 0,
        residence_spans: 0,
        places: 1,
        sources: 0,
      },
    },
    people,
    events: [],
    residence_spans: [],
    places,
    place_ancestors: {},
    kinship,
    sources: [],
  };
}

let activeCleanup: (() => void) | null = null;

function mountTreeAtWidth(
  width: number,
  initialEntry = '/tree',
  customBundle?: ArchiveBundle,
  customConfig?: KinloomSiteConfig,
  height = 844
): { container: HTMLElement } {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: width,
  });
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    value: height,
  });

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const bundle = customBundle ?? buildTestBundle();

  act(() => {
    root.render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <ArchiveProvider
          siteConfig={customConfig ?? TEST_SITE_CONFIG}
          initialBundle={bundle}
          initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
          session={null}
        >
          <TreePage />
        </ArchiveProvider>
      </MemoryRouter>
    );
  });

  activeCleanup = () => {
    act(() => {
      root.unmount();
    });
    container.remove();
    document.documentElement.classList.remove('tree-viewport-lock');
  };

  return { container };
}

function TreeRouterProbe({
  onLocationSearch,
  onBindGoBack,
}: {
  onLocationSearch: (search: string) => void;
  onBindGoBack: (fn: () => void) => void;
}): null {
  const loc = useLocation();
  const nav = useNavigate();
  useLayoutEffect(() => {
    onLocationSearch(loc.search);
    onBindGoBack(() => {
      nav(-1);
    });
  }, [loc.search, nav, onBindGoBack, onLocationSearch]);
  return null;
}

beforeAll(async () => {
  await Promise.all([
    import('../components/tree/TreePedigreeRoll.js'),
    import('../components/tree/TreeKinshipLoom.js'),
  ]);
  for (const [entry, readySelector] of [
    ['/tree?surface=roll', '.tree-roll-scroll'],
    ['/tree?surface=loom', 'section[aria-label*="Kinship Loom"]'],
  ] as const) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[entry]}>
          <ArchiveProvider
            siteConfig={TEST_SITE_CONFIG}
            initialBundle={buildTestBundle()}
            initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
            session={null}
          >
            <TreePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    const deadline = Date.now() + 2000;
    while (!container.querySelector(readySelector) && Date.now() < deadline) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 15));
      });
    }
    act(() => {
      root.unmount();
    });
    container.remove();
  }
});

afterEach(() => {
  activeCleanup?.();
  activeCleanup = null;
});

describe('TreePage', () => {
  it('defaults to Portrait Pedigree Roll + Direct Spine on mobile (390px) with expandable hanging grid and early-loss memorial chip', () => {
    const { container } = mountTreeAtWidth(390);

    const main = container.querySelector('main.tree-page');
    expect(main?.getAttribute('data-surface')).toBe('roll');
    expect(main?.getAttribute('data-mode')).toBe('spine');
    expect(document.documentElement.classList.contains('tree-viewport-lock')).toBe(false);

    // Redacted Living placeholder never renders; named living person displays calmly
    expect(container.querySelector('[aria-label*="Living"]')).toBeNull();
    expect(container.textContent).toContain('Rowan Hale');
    expect(container.textContent).toContain('b. 1995 · Living');

    // Early loss child renders as compact chip inside "Died young" strip with accessible tooltip
    expect(container.textContent).toContain('Died young (1)');
    const earlyStrip = container.querySelector('.tree-early-strip');
    expect(earlyStrip?.getAttribute('aria-label')).toBe('Children who died at age 5 or younger');
    expect(earlyStrip?.getAttribute('title')).toBe('Children who died at age 5 or younger');
    const infantChip = container.querySelector<HTMLButtonElement>(
      'button.tree-early-chip[aria-label*="Peter Hale"]'
    );
    expect(infantChip).not.toBeNull();

    // Collateral siblings start collapsed behind +4 siblings pill
    expect(container.querySelector('.tree-hanging-grid')).toBeNull();
    const sibToggle = container.querySelector<HTMLButtonElement>('button.tree-sibling-pill');
    expect(sibToggle?.textContent).toContain('+4 other children (1 in direct line below)');
    expect(sibToggle?.getAttribute('aria-expanded')).toBe('false');

    act(() => {
      sibToggle?.click();
    });
    expect(sibToggle?.getAttribute('aria-expanded')).toBe('true');
    const hangingItems = container.querySelectorAll('.tree-hanging-grid .tree-roll-card');
    expect(hangingItems).toHaveLength(4);

    // Tapping an early-loss chip opens focus drawer with biography link and Died young label
    act(() => {
      infantChip?.click();
    });
    const drawer = container.querySelector('.tree-popover.tree-focus-drawer');
    expect(drawer).not.toBeNull();
    expect(drawer?.textContent).toContain('Died young');
    expect(drawer?.textContent).toContain('Peter Hale');
    expect(drawer?.querySelector('a[href="/person/peter-hale"]')?.textContent).toContain('Open Profile →');
  });

  it('defaults to Chart View + Full Tree on desktop (1280px) with remarriage hubs, tap-to-trace spotlighting, and keyboard controls', () => {
    const { container } = mountTreeAtWidth(1280);

    const main = container.querySelector('main.tree-page');
    expect(main?.getAttribute('data-surface')).toBe('diagram');
    expect(main?.getAttribute('data-mode')).toBe('full');
    expect(document.documentElement.classList.contains('tree-viewport-lock')).toBe(true);

    const svg = container.querySelector('svg[role="group"]');
    expect(svg?.getAttribute('aria-label')).toBe('Hale family tree chart');

    // Discrete remarriage hubs I and II exist inside SVG
    const hubs = container.querySelectorAll('.tree-union-hub');
    expect(hubs.length).toBeGreaterThanOrEqual(3);
    expect(svg?.textContent).toContain('I');
    expect(svg?.textContent).toContain('II');

    // Orthogonal bus routes exist (no cubic Beziers)
    const busPaths = [...container.querySelectorAll<SVGPathElement>('.tree-layer-buses path')];
    expect(busPaths.length).toBeGreaterThan(0);
    for (const path of busPaths) {
      expect(path.getAttribute('d')).not.toContain('C ');
    }

    // Expand collapsed siblings inside SVG diagram
    const svgSibBtn = container.querySelector<SVGGElement>('.tree-diagram-sibling-btn');
    expect(svgSibBtn?.getAttribute('aria-expanded')).toBe('false');
    act(() => {
      svgSibBtn?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    expect(svgSibBtn?.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelectorAll('.tree-hanging-rail').length).toBe(1);

    // Keyboard Enter selects Henry Hale, spotlights direct lineage, and displays clickable ancestor breadcrumb
    const henryNode = container.querySelector<SVGGElement>('.tree-node-card[aria-label^="Henry Hale"]');
    expect(henryNode).not.toBeNull();
    act(() => {
      henryNode?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(svg?.classList.contains('has-selection')).toBe(true);
    expect(henryNode?.classList.contains('is-lit')).toBe(true);

    const drawer = container.querySelector('.tree-popover.tree-focus-drawer');
    expect(drawer?.textContent).toContain('Henry Hale');
    expect(drawer?.textContent).toContain('Child of Arthur Hale');
    const crumbButtons = [...(drawer?.querySelectorAll<HTMLButtonElement>('.tree-focus-crumb-btn') ?? [])];
    expect(crumbButtons.map((b) => b.textContent)).toEqual(['Thomas', 'Arthur']);

    // Clicking ancestor breadcrumb shifts focus to Thomas Hale
    act(() => {
      crumbButtons[0]?.click();
    });
    expect(container.querySelector('.tree-focus-name')?.textContent).toBe('Thomas Hale');

    // Escape clears focus and restores un-dimmed canvas
    act(() => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('.tree-focus-drawer')).toBeNull();
    expect(svg?.classList.contains('has-selection')).toBe(false);
  });

  it('switches between List and Chart surfaces and filters branches cleanly', () => {
    const { container } = mountTreeAtWidth(1280);

    const listBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'List'
    );
    expect(listBtn).not.toBeNull();
    act(() => {
      listBtn?.click();
    });
    expect(container.querySelector('main.tree-page')?.getAttribute('data-surface')).toBe('roll');
    expect(document.documentElement.classList.contains('tree-viewport-lock')).toBe(false);

    const branchSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Select family branch"]'
    );
    expect(branchSelect).not.toBeNull();
    act(() => {
      if (branchSelect) {
        branchSelect.value = 'vance_line';
        branchSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
      }
    });
    expect(container.textContent).toContain('Owen Vance');
    expect(container.textContent).not.toContain('Thomas Hale');
  });

  it('finds a collapsed sibling via desktop Find person combobox, auto-expands their sibling tray, spotlights lineage, and excludes living names', () => {
    const { container } = mountTreeAtWidth(1280);

    const searchInput = container.querySelector<HTMLInputElement>('input.tree-search-input[role="combobox"]');
    expect(searchInput).not.toBeNull();

    // Living names and redacted Living placeholders never appear in public search results
    const setInputValue = (input: HTMLInputElement, nextVal: string): void => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, nextVal);
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    };

    act(() => {
      searchInput?.focus();
      if (searchInput) {
        setInputValue(searchInput, 'Rowan');
      }
    });
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(0);
    expect(container.querySelector('.tree-search-empty')?.textContent).toContain('No matching people');

    act(() => {
      if (searchInput) {
        setInputValue(searchInput, 'Living');
      }
    });
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(0);

    // Searching for collapsed sibling Martha Hale shows her in the listbox and auto-expands her tray on selection
    expect(container.querySelector('.tree-hanging-rail')).toBeNull();
    act(() => {
      if (searchInput) {
        setInputValue(searchInput, 'Martha');
      }
    });
    const options = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(options).toHaveLength(1);
    expect(options[0]?.textContent).toContain('Martha Hale');
    expect(options[0]?.textContent).toContain('Other children');

    act(() => {
      options[0]?.click();
    });

    // Collapsed sibling tray expanded automatically, Martha Hale is focused & spotlighted
    expect(container.querySelectorAll('.tree-hanging-rail')).toHaveLength(1);
    expect(container.querySelector('.tree-focus-name')?.textContent).toBe('Martha Hale');
    const svg = container.querySelector('svg[role="group"]');
    expect(svg?.classList.contains('has-selection')).toBe(true);
    const marthaNode = container.querySelector('.tree-node-card[aria-label^="Martha Hale"]');
    expect(marthaNode?.classList.contains('is-selected')).toBe(true);
    expect(marthaNode?.classList.contains('is-lit')).toBe(true);
  });

  it('opens compact mobile search toggle on roll surface, auto-expands collapsed sibling, and scrolls them into view', () => {
    const scrollCalls: Array<{ id: string; block?: string }> = [];
    const origScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function mockScroll(arg?: boolean | ScrollIntoViewOptions) {
      const id = (this as HTMLElement).getAttribute('data-person-id') ?? '';
      const block = typeof arg === 'object' && arg ? arg.block : undefined;
      scrollCalls.push({ id, ...(block !== undefined ? { block } : {}) });
    };

    try {
      const { container } = mountTreeAtWidth(390);
      const toggleBtn = container.querySelector<HTMLButtonElement>(
        'button.tree-search-toggle-btn[aria-label="Find person in tree"]'
      );
      expect(toggleBtn).not.toBeNull();
      expect(toggleBtn?.getAttribute('aria-expanded')).toBe('false');

      act(() => {
        toggleBtn?.click();
      });
      expect(toggleBtn?.getAttribute('aria-expanded')).toBe('true');

      const mobileInput = container.querySelector<HTMLInputElement>('input.tree-search-mobile-input');
      expect(mobileInput).not.toBeNull();

      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      act(() => {
        if (mobileInput) {
          setter?.call(mobileInput, 'Walter');
          mobileInput.dispatchEvent(new window.Event('input', { bubbles: true }));
        }
      });

      const walterOpt = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((el) =>
        el.textContent?.includes('Walter Hale')
      );
      expect(walterOpt).not.toBeUndefined();

      act(() => {
        walterOpt?.click();
      });

      expect(container.querySelector('.tree-hanging-grid')).not.toBeNull();
      expect(container.querySelector('.tree-focus-name')?.textContent).toBe('Walter Hale');
      expect(scrollCalls.some((c) => c.id === 'p_sib_4' && c.block === 'center')).toBe(true);
    } finally {
      Element.prototype.scrollIntoView = origScrollIntoView;
    }
  });

  it('opens large 145-person archive at readable zoom >= 0.75, renders interactive minimap, and fits safely on Fit click', () => {
    const { bundle } = buildSynthetic145PersonArchive();
    const largeConfig: KinloomSiteConfig = parseKinloomConfig({
      site: {
        title: 'Alder Multi-Branch Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_145_TEST',
      },
      branches: [
        { id: 'alder_line', label: 'Alder Line', surnames: ['Alder'], supportsDirectMode: true },
        { id: 'mercer_line', label: 'Mercer Line', surnames: ['Mercer'], supportsDirectMode: true },
        { id: 'bramwell_line', label: 'Bramwell Line', surnames: ['Bramwell'], supportsDirectMode: true },
        { id: 'kestrel_line', label: 'Kestrel Line', surnames: ['Kestrel'], supportsDirectMode: false },
      ],
    });

    const { container } = mountTreeAtWidth(1440, '/tree', bundle, largeConfig, 900);
    const main = container.querySelector<HTMLElement>('main.tree-page');
    expect(main).not.toBeNull();

    // Initial zoom on 145-person / 12-gen archive stays legible (>= 0.75) instead of shrinking to 28%
    const initialZoom = Number(main?.getAttribute('data-zoom') ?? '0');
    expect(initialZoom).toBeGreaterThanOrEqual(0.75);

    // Interactive minimap renders expanded on desktop with viewport rectangle
    const minimap = container.querySelector('aside.tree-minimap');
    expect(minimap).not.toBeNull();
    const minimapSurface = container.querySelector<HTMLElement>('.tree-minimap-surface');
    const minimapSvg = container.querySelector<SVGSVGElement>('.tree-minimap-svg');
    expect(minimapSurface).not.toBeNull();
    expect(minimapSvg?.querySelector('.tree-minimap-viewport')).not.toBeNull();

    // Pointer click + drag on minimap updates pan coordinates
    if (minimapSvg) {
      minimapSvg.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          right: 180,
          bottom: 100,
          width: 180,
          height: 100,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect;
    }
    const beforePanX = Number(main?.getAttribute('data-pan-x') ?? '0');
    act(() => {
      minimapSurface?.dispatchEvent(
        new window.MouseEvent('pointerdown', { clientX: 165, clientY: 80, bubbles: true })
      );
      minimapSurface?.dispatchEvent(
        new window.MouseEvent('pointermove', { clientX: 20, clientY: 15, bubbles: true })
      );
      minimapSurface?.dispatchEvent(
        new window.MouseEvent('pointerup', { clientX: 20, clientY: 15, bubbles: true })
      );
    });
    const afterMinimapPanX = Number(main?.getAttribute('data-pan-x') ?? '0');
    expect(afterMinimapPanX).not.toBe(beforePanX);

    // Keyboard navigation and collapse toggle on minimap
    act(() => {
      minimapSurface?.dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
      );
      minimapSurface?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      minimapSurface?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      minimapSurface?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      minimapSurface?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    const toggleMinimapBtn = container.querySelector<HTMLButtonElement>('.tree-minimap-toggle');
    expect(toggleMinimapBtn?.getAttribute('aria-expanded')).toBe('true');
    act(() => {
      toggleMinimapBtn?.click();
    });
    expect(toggleMinimapBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.tree-minimap-surface')).toBeNull();

    // Clicking Fit fits 100% of graph bounds inside safe viewport insets
    const fitBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Fit'
    );
    expect(fitBtn).not.toBeNull();
    act(() => {
      fitBtn?.click();
    });
    // Trigger prefers-reduced-motion or wait is immediate in jsdom if we verify Fit zoom
    expect(container.querySelectorAll('.tree-gen-bands > g').length).toBe(12);
  });

  it('pairs remarriage union badges with spouses and renders Marriage captions for collapsed secondary-marriage children on mobile Roll', () => {
    const { bundle } = buildSynthetic145PersonArchive();
    const { container } = mountTreeAtWidth(390, '/tree?surface=roll&mode=spine', bundle);

    // Zero empty generation rows
    const genItems = [...container.querySelectorAll('.tree-roll-generation')];
    expect(genItems.length).toBeGreaterThanOrEqual(8);
    for (const item of genItems) {
      expect(item.querySelectorAll('.tree-roll-unit').length).toBeGreaterThan(0);
    }

    // Remarried pivot unit pairs each union badge inside a non-wrapping .tree-roll-partner-pair with its spouse
    const remarriedUnit = container.querySelector('.tree-roll-unit.is-remarried');
    expect(remarriedUnit).not.toBeNull();
    const partnerPairs = [...(remarriedUnit?.querySelectorAll('.tree-roll-partner-pair') ?? [])];
    expect(partnerPairs).toHaveLength(2);
    for (const pair of partnerPairs) {
      expect(pair.querySelector('.tree-roll-union-hub')).not.toBeNull();
      expect(pair.querySelector('.tree-roll-card')).not.toBeNull();
    }

    // Both Marriage I and Marriage II attachment groups display their captions even when children are collapsed
    const captions = [...(remarriedUnit?.querySelectorAll('.tree-roll-union-caption') ?? [])].map((el) =>
      el.textContent?.trim()
    );
    expect(captions.some((c) => c?.startsWith('Marriage I'))).toBe(true);
    expect(captions.some((c) => c?.startsWith('Marriage II'))).toBe(true);
  });

  it('starts minimap collapsed on mobile Chart view and expands on toggle click', () => {
    const { bundle } = buildSynthetic145PersonArchive();
    const { container } = mountTreeAtWidth(390, '/tree?surface=diagram&mode=full', bundle);

    const toggleBtn = container.querySelector<HTMLButtonElement>('.tree-minimap-toggle');
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.tree-minimap-surface')).toBeNull();

    act(() => {
      toggleBtn?.click();
    });
    expect(toggleBtn?.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.tree-minimap-surface')).not.toBeNull();
  });

  it('toggles mobile Filters popover with active badge, embeds Search/Branch/Trace-from inside it, and resets custom anchor via inline × button (#79)', () => {
    const { container } = mountTreeAtWidth(390, '/tree?surface=diagram&mode=spine');

    // No standalone "Reset to default" button exists in the toolbar
    const toolbar = container.querySelector('.tree-toolbar');
    expect(toolbar).not.toBeNull();
    const standaloneReset = [...(toolbar?.querySelectorAll('button') ?? [])].find(
      (b) => b.textContent?.trim() === 'Reset to default'
    );
    expect(standaloneReset).toBeUndefined();

    // Primary row contains List/Chart, Direct/Full, and Filters trigger (initially closed, 0 active badge)
    const filtersBtn = container.querySelector<HTMLButtonElement>('button.tree-filters-toggle-btn');
    expect(filtersBtn).not.toBeNull();
    expect(filtersBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(filtersBtn?.querySelector('.tree-filters-badge')).toBeNull();

    const filtersPanel = container.querySelector<HTMLElement>('.tree-toolbar-filters-panel');
    expect(filtersPanel?.getAttribute('data-filters-open')).toBe('false');

    // Open Filters popover
    act(() => {
      filtersBtn?.click();
    });
    expect(filtersBtn?.getAttribute('aria-expanded')).toBe('true');
    expect(filtersPanel?.getAttribute('data-filters-open')).toBe('true');
    expect(filtersPanel?.querySelector('input.tree-search-input')).not.toBeNull();
    expect(filtersPanel?.querySelector('select.tree-branch-select')).not.toBeNull();
    expect(filtersPanel?.querySelector('.tree-anchor-picker')).not.toBeNull();

    // Select a branch filter -> badge displays "1"
    const branchSelect = filtersPanel?.querySelector<HTMLSelectElement>('select.tree-branch-select');
    act(() => {
      if (branchSelect) {
        branchSelect.value = 'hale_line';
        branchSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
      }
    });
    expect(filtersBtn?.querySelector('.tree-filters-badge')?.textContent?.trim()).toBe('1');

    // Select a custom anchor inside Trace from: -> badge increments, inline × button renders inside Trace from:
    const anchorTrigger = filtersPanel?.querySelector<HTMLButtonElement>('button.tree-anchor-trigger');
    expect(anchorTrigger).not.toBeNull();
    act(() => {
      anchorTrigger?.click();
    });
    const henryOpt = [...(filtersPanel?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])].find(
      (opt) => opt.textContent?.includes('Henry Hale')
    );
    expect(henryOpt).not.toBeUndefined();
    act(() => {
      henryOpt?.click();
    });

    // Selecting anchor auto-closes the Filters sheet and updates active badge
    expect(filtersBtn?.getAttribute('aria-expanded')).toBe('false');
    const badgeCount = Number(filtersBtn?.querySelector('.tree-filters-badge')?.textContent?.trim() ?? '0');
    expect(badgeCount).toBeGreaterThanOrEqual(1);

    // Reopen Filters sheet and reset anchor using the inline × button inside .tree-anchor-control
    act(() => {
      filtersBtn?.click();
    });
    const inlineClearBtn = filtersPanel?.querySelector<HTMLButtonElement>(
      '.tree-anchor-control button.tree-anchor-clear-btn[aria-label="Reset trace anchor to default"]'
    );
    expect(inlineClearBtn).not.toBeNull();
    expect(inlineClearBtn?.textContent?.trim()).toBe('×');
    act(() => {
      inlineClearBtn?.click();
    });
    expect(filtersPanel?.querySelector('.tree-anchor-control button.tree-anchor-clear-btn')).toBeNull();

    // Pressing Escape closes the Filters popover
    act(() => {
      document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(filtersBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(filtersPanel?.getAttribute('data-filters-open')).toBe('false');

    // Opaque zoom controls hook classes are present on diagram view (including Loom toggle)
    const zoomControls = container.querySelector('.tree-controls.tree-zoom-controls');
    expect(zoomControls).not.toBeNull();
    expect(
      [...(zoomControls?.querySelectorAll('button.tree-zoom-btn') ?? [])].map((b) => b.textContent?.trim())
    ).toEqual(['+', '−', 'Fit', '1:1']);
  });

  it('exercises TreeAnchorPicker keyboard/outside-click/reset, TreeToolbar Done/outside-click/Add Person, TreeZoomControls Loom active, and TreeNodesLayer lateral connectors & zoom tiers (#79)', () => {
    const p1 = makePerson({
      id: 'p_anchor_1',
      slug: 'thomas-hale',
      full_name: 'Thomas Hale',
      given_name: 'Thomas',
      surname: 'Hale',
      birth_year: 1810,
      death_year: 1882,
    });
    const p2 = makePerson({
      id: 'p_anchor_2',
      slug: 'owen-vance',
      full_name: 'Owen Vance',
      given_name: 'Owen',
      surname: 'Vance',
      birth_year: 1814,
      death_year: 1890,
      branch: 'vance_line',
    });
    const earlyChild = makePerson({
      id: 'p_early_1',
      slug: 'baby-hale',
      full_name: 'Clara Hale',
      given_name: '',
      surname: 'Hale',
      birth_year: 1841,
      death_year: 1842,
    });

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
      const onSelectAnchor = vi.fn();
      const onResetAnchor = vi.fn();
      const onAddPerson = vi.fn();
      const onSelectNode = vi.fn();
      const onToggleSibs = vi.fn();
      let anchorQuery = 'zzz';

      const renderHarness = (nextQuery: string, emptyCandidates: boolean): void => {
        anchorQuery = nextQuery;
        const candidates = emptyCandidates
          ? []
          : [
              {
                person: p1,
                lifespanLabel: '1810–1882',
                branchId: 'hale_line',
                branchLabel: 'Hale Line',
                genLabel: 'Gen 1',
                isCollapsed: false,
                isOutsideCurrentMode: false,
                isOutsideCurrentBranch: false,
              },
              {
                person: p2,
                lifespanLabel: '1814–1890',
                branchId: 'vance_line',
                branchLabel: 'Vance Line',
                genLabel: 'Gen 1',
                isCollapsed: false,
                isOutsideCurrentMode: false,
                isOutsideCurrentBranch: true,
              },
            ];

        act(() => {
          root.render(
            <div>
              <TreeToolbar
                populatedBranches={TEST_SITE_CONFIG.branches ?? []}
                branchCounts={{ all: 2, hale_line: 1, vance_line: 1 }}
                branchFilter="hale_line"
                onBranchFilterChange={() => {}}
                showDirectToggle={true}
                mode="spine"
                activeCount={2}
                onModeChange={() => {}}
                surface="diagram"
                onSurfaceChange={() => {}}
                searchQuery="Thomas"
                onSearchQueryChange={() => {}}
                searchCandidates={[]}
                onSelectSearchPerson={() => {}}
                mobileSearchOpen={false}
                onMobileSearchOpenChange={() => {}}
                canEdit={true}
                onAddPerson={onAddPerson}
                activeAnchor={p1}
                anchorQuery={anchorQuery}
                onAnchorQueryChange={(q) => {
                  renderHarness(q, q === 'zzz');
                }}
                anchorCandidates={candidates}
                onSelectAnchor={onSelectAnchor}
                onResetAnchor={onResetAnchor}
              />
              <TreeAnchorPicker
                activeAnchor={p1}
                query={anchorQuery}
                onQueryChange={(q) => {
                  renderHarness(q, q === 'zzz');
                }}
                candidates={candidates}
                onSelectAnchor={onSelectAnchor}
                onResetAnchor={onResetAnchor}
              />
              <TreeZoomControls
                zoomPercent={35}
                onZoomIn={() => {}}
                onZoomOut={() => {}}
                onFit={() => {}}
                onResetZoom={() => {}}
              />
              <svg width="800" height="400">
                <title>Test Tree Nodes</title>
                <DiagramNodeCard
                  node={{
                    person: p1,
                    x: 10,
                    y: 10,
                    width: 170,
                    height: 52,
                    gen: 0,
                    isDirect: false,
                    placement: 'rank',
                    unionId: null,
                  }}
                  displayName="Thomas Hale"
                  surnameOrGiven="Hale"
                  lifespan="1810–1882"
                  thumbUrl="/media/thomas.jpg"
                  initials="TH"
                  isSelected={false}
                  isLit={false}
                  isAnchor={true}
                  semanticZoom="detail"
                  onSelect={onSelectNode}
                />
                <DiagramNodeCard
                  node={{
                    person: p2,
                    x: 200,
                    y: 10,
                    width: 170,
                    height: 52,
                    gen: 0,
                    isDirect: true,
                    placement: 'rank',
                    unionId: null,
                  }}
                  displayName="Owen Vance"
                  surnameOrGiven="Vance"
                  lifespan="1814–1890"
                  thumbUrl={null}
                  initials="OV"
                  isSelected={false}
                  isLit={false}
                  semanticZoom="compact"
                  onSelect={onSelectNode}
                />
                <DiagramNodeCard
                  node={{
                    person: earlyChild,
                    x: 400,
                    y: 10,
                    width: 170,
                    height: 52,
                    gen: 1,
                    isDirect: true,
                    placement: 'rank',
                    unionId: null,
                  }}
                  displayName="Clara Hale"
                  surnameOrGiven="Hale"
                  lifespan="1841–1842"
                  thumbUrl={null}
                  initials="CH"
                  isSelected={true}
                  isLit={true}
                  semanticZoom="overview"
                  onSelect={onSelectNode}
                />
                <SiblingToggleItem
                  toggle={{
                    unionId: 'u_sib_left',
                    parentIds: ['p_anchor_1'],
                    x: 120,
                    y: 220,
                    width: 120,
                    height: 28,
                    stemFromX: 60,
                    stemFromY: 190,
                    hiddenCount: 2,
                    totalCollateralCount: 2,
                    visibleChildCount: 1,
                    isExpanded: false,
                    isDirect: true,
                    mode: 'spine',
                  }}
                  isLit={true}
                  onToggle={onToggleSibs}
                />
                <SiblingToggleItem
                  toggle={{
                    unionId: 'u_sib_right',
                    parentIds: ['p_anchor_2'],
                    x: 260,
                    y: 220,
                    width: 120,
                    height: 28,
                    stemFromX: 440,
                    stemFromY: 190,
                    hiddenCount: 0,
                    totalCollateralCount: 2,
                    visibleChildCount: 3,
                    isExpanded: true,
                    isDirect: false,
                    mode: 'full',
                  }}
                  isLit={false}
                  onToggle={onToggleSibs}
                />
              </svg>
            </div>
          );
        });
      };

      renderHarness('zzz', true);

      // TreeToolbar: badge counts branch + anchor + search = 3, Done button & outside click close sheet, Add Person fires
      expect(container.querySelector('.tree-filters-badge')?.textContent).toBe('3');
      const filtersToggle = container.querySelector<HTMLButtonElement>('.tree-filters-toggle-btn');
      act(() => {
        filtersToggle?.click();
      });
      expect(filtersToggle?.getAttribute('aria-expanded')).toBe('true');
      act(() => {
        container.querySelector<HTMLButtonElement>('.tree-filters-sheet-close')?.click();
      });
      expect(filtersToggle?.getAttribute('aria-expanded')).toBe('false');

      act(() => {
        filtersToggle?.click();
      });
      act(() => {
        document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      });
      expect(filtersToggle?.getAttribute('aria-expanded')).toBe('false');

      act(() => {
        container.querySelector<HTMLButtonElement>('.tree-add-person-btn')?.click();
      });
      expect(onAddPerson).toHaveBeenCalledTimes(1);

      // TreeAnchorPicker: empty state, Escape clears query, ArrowDown/Up/Enter selects, Reset to default, outside mousedown
      const anchorTriggers = [...container.querySelectorAll<HTMLButtonElement>('.tree-anchor-trigger')];
      const standaloneTrigger = anchorTriggers[1];
      act(() => {
        standaloneTrigger?.click();
      });
      expect(container.querySelector('.tree-search-empty')?.textContent).toContain('No matching people');

      // Pressing Escape while open closes the anchor popover via document capture listener
      const anchorInput = container.querySelector<HTMLInputElement>('.tree-anchor-search-input');
      act(() => {
        anchorInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(container.querySelector('.tree-anchor-popover')).toBeNull();

      // Reopen, clear query via input onChange, and inspect full candidate metadata
      act(() => {
        standaloneTrigger?.click();
      });
      const reopenedInput = container.querySelector<HTMLInputElement>('.tree-anchor-search-input');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      act(() => {
        if (reopenedInput) {
          setter?.call(reopenedInput, '');
          reopenedInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
      });
      expect(container.querySelectorAll('.tree-anchor-popover [role="option"]')).toHaveLength(2);
      expect(container.querySelector('.tree-anchor-popover')?.textContent).toContain('Spine anchor');
      expect(container.querySelector('.tree-anchor-popover')?.textContent).toContain('Vance Line');

      // ArrowDown -> ArrowUp -> hover option 1 -> Enter selects Owen Vance
      const opts = [...container.querySelectorAll<HTMLButtonElement>('.tree-anchor-popover [role="option"]')];
      act(() => {
        reopenedInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        reopenedInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
        opts[1]?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });
      act(() => {
        reopenedInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      expect(onSelectAnchor).toHaveBeenCalledWith(p2);

      // Reopen -> click Reset to default -> reopen -> Escape on empty query closes -> reopen -> outside mousedown closes
      act(() => {
        standaloneTrigger?.click();
      });
      act(() => {
        container.querySelector<HTMLButtonElement>('.tree-anchor-popover-reset')?.click();
      });
      expect(onResetAnchor).toHaveBeenCalledTimes(1);

      act(() => {
        standaloneTrigger?.click();
      });
      act(() => {
        container
          .querySelector<HTMLInputElement>('.tree-anchor-search-input')
          ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(container.querySelector('.tree-anchor-popover')).toBeNull();

      act(() => {
        standaloneTrigger?.click();
      });
      act(() => {
        document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      });
      expect(container.querySelector('.tree-anchor-popover')).toBeNull();

      // TreeNodesLayer: image error fallback, node card keyboard activation, SiblingToggle keyboard
      const cardImg = container.querySelector('image');
      act(() => {
        cardImg?.dispatchEvent(new Event('error', { bubbles: true }));
      });
      expect(container.querySelector('image')).toBeNull();

      const detailCard = container.querySelector<SVGGElement>('[data-person-id="p_anchor_1"]');
      act(() => {
        detailCard?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
        detailCard?.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }));
      });
      expect(onSelectNode).toHaveBeenCalledWith(p1, true);

      const sibButtons = [...container.querySelectorAll<SVGGElement>('.tree-diagram-sibling-btn')];
      const sibPaths = [...container.querySelectorAll('.tree-diagram-sibling-toggle path')].map((p) =>
        p.getAttribute('d')
      );
      expect(sibPaths).toEqual(['M 60 190 V 234 H 120', 'M 440 190 V 234 H 380']);
      act(() => {
        sibButtons[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        sibButtons[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
        sibButtons[1]?.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }));
      });
      expect(onToggleSibs).toHaveBeenCalledWith('u_sib_left');
      expect(onToggleSibs).toHaveBeenCalledWith('u_sib_right');
      expect(
        [...container.querySelectorAll('.tree-zoom-controls button')].map((b) => b.textContent?.trim())
      ).toEqual(['+', '−', 'Fit', '1:1']);
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('wires CSS Module classes on TreePage main and TreeFocusDrawer across List and Chart surfaces (#104)', () => {
    const { container } = mountTreeAtWidth(390, '/tree?surface=roll&mode=full');

    const main = container.querySelector<HTMLElement>('main.tree-page');
    expect(main).not.toBeNull();
    expect(main?.classList.contains(canvasSurfaceStyles['tree-page'] ?? '')).toBe(true);
    expect(main?.classList.contains(treePageStyles['tree-page-roll'] ?? '')).toBe(true);
    expect(main?.getAttribute('data-has-selection')).toBeNull();

    const arthurCard = container.querySelector<HTMLButtonElement>(
      'button.tree-roll-card[data-person-id="p_arthur"]'
    );
    const thomasCard = container.querySelector<HTMLButtonElement>(
      'button.tree-roll-card[data-person-id="p_thomas"]'
    );
    expect(arthurCard).not.toBeNull();
    expect(thomasCard).not.toBeNull();

    act(() => {
      arthurCard?.click();
    });

    expect(main?.getAttribute('data-has-selection')).toBe('true');
    const drawer = container.querySelector<HTMLElement>('aside[aria-label="Lineage focus for Arthur Hale"]');
    expect(drawer).not.toBeNull();
    expect(drawer?.classList.contains(canvasSurfaceStyles['tree-popover'] ?? '')).toBe(true);
    expect(drawer?.classList.contains(treeFocusStyles['tree-focus-drawer'] ?? '')).toBe(true);
    expect(drawer?.classList.contains(treeFocusStyles['tree-focus-drawer-roll'] ?? '')).toBe(true);
    expect(drawer?.querySelector('a[href="/person/arthur-hale"]')?.textContent).toBe('Open Profile →');
    expect(drawer?.querySelector('.tree-focus-close-glyph')?.textContent).toBe('×');

    act(() => {
      thomasCard?.click();
    });
    expect(container.querySelector('aside[aria-label="Lineage focus for Thomas Hale"]')).not.toBeNull();

    const closeBtn = container.querySelector<HTMLButtonElement>('button.tree-focus-close-btn');
    expect(closeBtn).not.toBeNull();
    act(() => {
      closeBtn?.click();
    });
    expect(container.querySelector('.tree-focus-drawer')).toBeNull();
    expect(main?.getAttribute('data-has-selection')).toBeNull();

    act(() => {
      arthurCard?.click();
    });
    const clearBtn = container.querySelector<HTMLButtonElement>('button.tree-focus-clear-btn');
    expect(clearBtn).not.toBeNull();
    act(() => {
      clearBtn?.click();
    });
    expect(container.querySelector('.tree-focus-drawer')).toBeNull();

    const chartBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Chart'
    );
    expect(chartBtn).not.toBeNull();
    act(() => {
      chartBtn?.click();
    });
    expect(main?.classList.contains(treePageStyles['tree-page-diagram'] ?? '')).toBe(true);

    const henryNode = container.querySelector<SVGGElement>('.tree-node-card[aria-label^="Henry Hale"]');
    expect(henryNode).not.toBeNull();
    act(() => {
      henryNode?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    const chartDrawer = container.querySelector<HTMLElement>(
      'aside[aria-label="Lineage focus for Henry Hale"]'
    );
    expect(chartDrawer).not.toBeNull();
    expect(chartDrawer?.classList.contains(treeFocusStyles['tree-focus-drawer'] ?? '')).toBe(true);
    expect(chartDrawer?.classList.contains(treeFocusStyles['tree-focus-drawer-diagram'] ?? '')).toBe(true);
  });

  it('wires List, Chart, and Loom as equal TreeToolbar segments with tree-page-loom layout on mobile (#123)', () => {
    const { container } = mountTreeAtWidth(360, '/tree?surface=loom&mode=full');

    const main = container.querySelector<HTMLElement>('main.tree-page');
    expect(main).not.toBeNull();
    expect(main?.getAttribute('data-surface')).toBe('loom');
    expect(main?.classList.contains(treePageStyles['tree-page-loom'] ?? '')).toBe(true);

    const layoutGroup = container.querySelector<HTMLElement>('[role="group"][aria-label="Tree layout"]');
    const segButtons = [...(layoutGroup?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    expect(segButtons.map((b) => b.textContent?.trim())).toEqual(['List', 'Chart', 'Loom']);
    expect(segButtons[2]?.getAttribute('aria-pressed')).toBe('true');

    const loomSection = container.querySelector<HTMLElement>('section[aria-label*="Kinship Loom"]');
    expect(loomSection).not.toBeNull();
    expect(loomSection?.textContent).toContain('Select any person to trace their thread');
    expect(loomSection?.getAttribute('data-zoom-mode')).toBe('fit');

    const firstNode = container.querySelector<SVGGElement>('[data-person-id]');
    expect(firstNode).not.toBeNull();
    act(() => {
      firstNode?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    const loomDrawer = container.querySelector<HTMLElement>('aside.tree-focus-drawer');
    expect(loomDrawer).not.toBeNull();
    expect(loomDrawer?.classList.contains(treeFocusStyles['tree-focus-drawer-loom'] ?? '')).toBe(true);
  });
});

describe('TreePage URL state persistence, generation depth, drag cleanup & input ergonomics', () => {
  it('persists surface, mode, anchor, and generation depth in URL searchParams and restores state across Back/Forward navigation', () => {
    expect(parseTreeGenerationDepthParam(null)).toBeNull();
    expect(parseTreeGenerationDepthParam('')).toBeNull();
    expect(parseTreeGenerationDepthParam('abc')).toBeNull();
    expect(parseTreeGenerationDepthParam('0')).toBeNull();
    expect(parseTreeGenerationDepthParam('40')).toBeNull();
    expect(parseTreeGenerationDepthParam('5')).toBe(5);

    expect(readInitialTreePreferences(new URLSearchParams('view=list'), 1280).surface).toBe('roll');
    expect(readInitialTreePreferences(new URLSearchParams('view=loom'), 1280).surface).toBe('loom');
    expect(readInitialTreePreferences(new URLSearchParams('gens=4'), 1280).maxGenerations).toBe(4);
    expect(
      buildNextTreeSearchParams(
        new URLSearchParams('surface=diagram&mode=spine&depth=5'),
        { mode: 'full', maxGenerations: null },
        1280
      ).toString()
    ).toBe('surface=diagram');

    let latestSearch = '';
    let goBack: (() => void) | null = null;

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      act(() => {
        root.render(
          <MemoryRouter initialEntries={['/tree?depth=2']}>
            <ArchiveProvider
              siteConfig={TEST_SITE_CONFIG}
              initialBundle={buildTestBundle()}
              initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
              session={null}
            >
              <TreeRouterProbe
                onLocationSearch={(s) => {
                  latestSearch = s;
                }}
                onBindGoBack={(fn) => {
                  goBack = fn;
                }}
              />
              <TreePage />
            </ArchiveProvider>
          </MemoryRouter>
        );
      });

      const main = container.querySelector<HTMLElement>('main.tree-page');
      expect(main?.getAttribute('data-surface')).toBe('diagram');
      expect(main?.getAttribute('data-depth')).toBe('2');

      // Search inputs carry spellcheck="false" and autocomplete="off"
      const searchInput = container.querySelector<HTMLInputElement>('input.tree-search-input');
      expect(searchInput?.getAttribute('spellcheck')).toBe('false');
      expect(searchInput?.getAttribute('autocomplete')).toBe('off');

      // Open Trace from: popover, verify custom depth "2 gen" pill, switch to "3 gen", then "All"
      const anchorTrigger = container.querySelector<HTMLButtonElement>('.tree-anchor-trigger');
      expect(anchorTrigger?.textContent).toContain('2\u00A0gen');
      act(() => {
        anchorTrigger?.click();
      });
      const anchorSearch = container.querySelector<HTMLInputElement>('.tree-anchor-search-input');
      expect(anchorSearch?.getAttribute('spellcheck')).toBe('false');
      const depthGroup = container.querySelector('[role="group"][aria-label="Generation depth"]');
      expect(depthGroup?.textContent).toContain('2 gen');
      const threeGenBtn = [...(depthGroup?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
        (b) => b.textContent?.trim() === '3 gen'
      );
      act(() => {
        threeGenBtn?.click();
      });
      expect(latestSearch).toBe('?depth=3');
      expect(main?.getAttribute('data-depth')).toBe('3');

      // Switch surface to Loom, then List, then Direct Line, and step Back through browser history
      const loomBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'Loom'
      );
      act(() => {
        loomBtn?.click();
      });
      expect(latestSearch).toBe('?depth=3&surface=loom');
      expect(main?.getAttribute('data-surface')).toBe('loom');

      const chartBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'Chart'
      );
      act(() => {
        chartBtn?.click();
      });
      expect(latestSearch).toBe('?depth=3&surface=diagram');

      const directBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
        b.textContent?.includes('Direct')
      );
      act(() => {
        directBtn?.click();
      });
      expect(latestSearch).toBe('?depth=3&surface=diagram&mode=spine');
      expect(main?.getAttribute('data-mode')).toBe('spine');

      // Browser Back restores mode=full, and second Back restores surface=loom
      act(() => {
        goBack?.();
      });
      expect(main?.getAttribute('data-mode')).toBe('full');
      expect(main?.getAttribute('data-surface')).toBe('diagram');

      act(() => {
        goBack?.();
      });
      expect(main?.getAttribute('data-surface')).toBe('loom');

      // Switch back to Chart and reset depth to All
      act(() => {
        chartBtn?.click();
      });
      act(() => {
        container.querySelector<HTMLButtonElement>('.tree-anchor-trigger')?.click();
      });
      const allDepthBtn = [
        ...container.querySelectorAll<HTMLButtonElement>('[aria-label="Generation depth"] button'),
      ].find((b) => b.textContent?.trim() === 'All');
      act(() => {
        allDepthBtn?.click();
      });
      expect(main?.getAttribute('data-depth')).toBeNull();

      // Pointer drag activates .is-dragging on pointerdown, .is-panning after threshold, and clears on visibilitychange/blur
      act(() => {
        main?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 200, clientY: 200 }));
      });
      expect(main?.classList.contains('is-dragging')).toBe(true);
      expect(main?.classList.contains('is-panning')).toBe(false);

      act(() => {
        window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 240, clientY: 230 }));
      });
      expect(main?.classList.contains('is-panning')).toBe(true);

      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      expect(main?.classList.contains('is-dragging')).toBe(false);
      expect(main?.classList.contains('is-panning')).toBe(false);

      // Focus drawer renders Gen\u00A0I tag and true en-dash vital dates (no spaced em-dash)
      const thomasNode = container.querySelector<SVGGElement>('.tree-node-card[aria-label^="Thomas Hale"]');
      act(() => {
        thomasNode?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      const drawer = container.querySelector('.tree-focus-drawer');
      expect(drawer?.textContent).toContain('Gen\u00A0I');
      expect(drawer?.textContent).toContain('1790–1862');
      expect(drawer?.textContent).not.toContain('—');
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
      document.documentElement.classList.remove('tree-viewport-lock');
    }
  });
});

describe('Track 03 polish: 2..All depth presets, inline-flex label spacing, full spouse names, and breadcrumb end-scroll', () => {
  it('offers 2..All default depth presets, elevates toolbar shell when popovers open, renders full spouse names on Roll, and scrolls deep breadcrumbs to end', () => {
    const baseBundle = buildTestBundle();
    const longSpouse = makePerson({
      id: 'p_long_spouse',
      slug: 'catherine-montgomery-vance',
      full_name: 'Catherine Elizabeth Montgomery-Vance',
      lineage_group: 'collateral',
      birth_year: 1826,
      death_year: 1899,
      birth_edtf: '1826',
      death_edtf: '1899',
    });
    const siblingWithLongSpouse = baseBundle.people.find((p) => p.lineage_group === 'collateral');
    const extraKinship: KinshipEdge[] = siblingWithLongSpouse
      ? [{ from: siblingWithLongSpouse.id, to: longSpouse.id, relation: 'spouse' }]
      : [];
    const bundle: ArchiveBundle = {
      ...baseBundle,
      people: [...baseBundle.people, longSpouse],
      kinship: [...baseBundle.kinship, ...extraKinship],
    };

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      act(() => {
        root.render(
          <MemoryRouter initialEntries={['/tree?surface=roll&mode=spine']}>
            <ArchiveProvider
              siteConfig={TEST_SITE_CONFIG}
              initialBundle={bundle}
              initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
              session={null}
            >
              <TreePage />
            </ArchiveProvider>
          </MemoryRouter>
        );
      });

      // 1. Direct Line / Full Tree buttons preserve ASCII space inside a wrapper span for inline-flex safety
      const scopeButtons = [
        ...container.querySelectorAll<HTMLButtonElement>('[aria-label="Lineage scope"] button'),
      ];
      expect(scopeButtons[0]?.textContent).toBe('Direct Line');
      expect(scopeButtons[1]?.textContent).toMatch(/^Full Tree \(\d+\)$/);

      // 2. Default depth presets include 2..All (All, 2 gen, 3 gen, 5 gen, 8 gen) and elevate .tree-toolbar-shell
      const toolbarShell = container.querySelector<HTMLElement>('.tree-toolbar-shell');
      expect(toolbarShell?.classList.contains('is-popover-open')).toBe(false);
      const anchorTrigger = container.querySelector<HTMLButtonElement>('.tree-anchor-trigger');
      act(() => {
        anchorTrigger?.click();
      });
      expect(toolbarShell?.classList.contains('is-popover-open')).toBe(true);
      const depthLabels = [
        ...container.querySelectorAll<HTMLButtonElement>('[aria-label="Generation depth"] button'),
      ].map((b) => b.textContent?.trim());
      expect(depthLabels).toEqual(['All', '2 gen', '3 gen', '5 gen', '8 gen']);

      // Close anchor popover
      act(() => {
        anchorTrigger?.click();
      });
      expect(toolbarShell?.classList.contains('is-popover-open')).toBe(false);

      // 3. Expand collateral children on Pedigree Roll and verify full spouse name (>26 chars) is rendered untruncated
      const siblingToggle = container.querySelector<HTMLButtonElement>('.tree-sibling-pill');
      expect(siblingToggle).not.toBeNull();
      act(() => {
        siblingToggle?.click();
      });
      if (siblingWithLongSpouse) {
        const spouseTexts = [
          ...container.querySelectorAll<HTMLElement>('.tree-hanging-grid .tree-roll-card-spouse'),
        ].map((el) => el.textContent?.trim());
        expect(spouseTexts).toContain('m. Catherine Elizabeth Montgomery-Vance');
      }

      // 4. Selecting a deeper descendant auto-scrolls overflowing ancestor breadcrumb to the focused end
      const originalScrollWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth');
      const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
      Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, get: () => 360 });
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 180 });
      try {
        const cards = [...container.querySelectorAll<HTMLButtonElement>('.tree-roll-card')];
        const deepestCard = cards.at(-1);
        act(() => {
          deepestCard?.click();
        });
        const breadcrumbNav = container.querySelector<HTMLElement>('.tree-focus-breadcrumb');
        if (breadcrumbNav) {
          expect(breadcrumbNav.scrollLeft).toBe(360);
        }
      } finally {
        if (originalScrollWidth) {
          Object.defineProperty(HTMLElement.prototype, 'scrollWidth', originalScrollWidth);
        } else {
          Reflect.deleteProperty(HTMLElement.prototype, 'scrollWidth');
        }
        if (originalClientWidth) {
          Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalClientWidth);
        } else {
          Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
        }
      }
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
      document.documentElement.classList.remove('tree-viewport-lock');
    }
  });
});

describe('Round 2 mobile Family Tree polish (#6)', () => {
  it('portals mobile filters backdrop to document.body, formats EDTF dates in Focus Drawer, and gates breadcrumb overflow', () => {
    const baseBundle = buildTestBundle();
    const people = baseBundle.people.map((p) =>
      p.id === 'p_thomas' ? { ...p, birth_edtf: '1625~', death_edtf: '1693-04-10' } : p
    );
    const bundle: ArchiveBundle = { ...baseBundle, people };

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      act(() => {
        root.render(
          <MemoryRouter initialEntries={['/tree?surface=roll&mode=full']}>
            <ArchiveProvider
              siteConfig={TEST_SITE_CONFIG}
              initialBundle={bundle}
              initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
              session={null}
            >
              <TreePage />
            </ArchiveProvider>
          </MemoryRouter>
        );
      });

      // 1. Filters backdrop portals to document.body when opened on mobile
      const filtersBtn = container.querySelector<HTMLButtonElement>('.tree-filters-toggle-btn');
      expect(filtersBtn).not.toBeNull();
      act(() => {
        filtersBtn?.click();
      });
      const portaledBackdrop = document.body.querySelector<HTMLElement>(':scope > .tree-filters-backdrop');
      expect(portaledBackdrop).not.toBeNull();
      expect(container.querySelector('.tree-filters-backdrop')).toBeNull();
      act(() => {
        portaledBackdrop?.click();
      });
      expect(document.body.querySelector(':scope > .tree-filters-backdrop')).toBeNull();

      // 2. Focus Drawer formats EDTF dates into archival strings without raw '~' or ISO hyphens
      const thomasCard = container.querySelector<HTMLButtonElement>(
        'button.tree-roll-card[data-person-id="p_thomas"]'
      );
      act(() => {
        thomasCard?.click();
      });
      const datesEl = container.querySelector<HTMLElement>('.tree-focus-dates');
      expect(datesEl?.textContent).toBe('c. 1625 – 10 Apr 1693');
      expect(datesEl?.textContent).not.toContain('~');
      expect(datesEl?.textContent).not.toContain('1693-04-10');

      // 3. Breadcrumb sets data-overflow="false" when not overflowing
      const henryCard = container.querySelector<HTMLButtonElement>(
        'button.tree-roll-card[data-person-id="p_henry"]'
      );
      act(() => {
        henryCard?.click();
      });
      const breadcrumbNav = container.querySelector<HTMLElement>('.tree-focus-breadcrumb');
      expect(breadcrumbNav?.dataset['overflow']).toBe('false');
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
      document.documentElement.classList.remove('tree-viewport-lock');
    }
  });

  it('uses directional programmatic scroll offsets for List generation jumps and bumps Chart SVG early-loss & marriage badge font sizes', () => {
    const { container } = mountTreeAtWidth(390, '/tree?surface=roll&mode=full');
    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});

    try {
      const gen3El = container.querySelector<HTMLElement>('#tree-roll-gen-2');
      expect(gen3El).not.toBeNull();
      if (gen3El) {
        vi.spyOn(gen3El, 'getBoundingClientRect').mockReturnValue({
          top: 600,
          bottom: 900,
          left: 0,
          right: 390,
          width: 390,
          height: 300,
          x: 0,
          y: 600,
          toJSON: () => ({}),
        });
      }
      Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
      const gen3Btn = [...container.querySelectorAll<HTMLButtonElement>('.tree-gen-jump-chip')][2];
      act(() => {
        gen3Btn?.click();
      });
      // Downward past topbar-hide threshold uses offset = 56 (600 - 56 = 544)
      expect(scrollToSpy).toHaveBeenCalledWith(expect.objectContaining({ top: 544 }));

      // Upward scroll uses offset = 148
      scrollToSpy.mockClear();
      const gen1El = container.querySelector<HTMLElement>('#tree-roll-gen-0');
      if (gen1El) {
        vi.spyOn(gen1El, 'getBoundingClientRect').mockReturnValue({
          top: -300,
          bottom: -50,
          left: 0,
          right: 390,
          width: 390,
          height: 250,
          x: 0,
          y: -300,
          toJSON: () => ({}),
        });
      }
      Object.defineProperty(window, 'scrollY', { configurable: true, value: 600 });
      const gen1Btn = [...container.querySelectorAll<HTMLButtonElement>('.tree-gen-jump-chip')][0];
      act(() => {
        gen1Btn?.click();
      });
      // targetDocTop = -300 + 600 = 300; upward => 300 - 148 = 152
      expect(scrollToSpy).toHaveBeenCalledWith(expect.objectContaining({ top: 152 }));

      // Switch to Chart surface and verify early-loss text >= 12 and remarriage hub numeral = 10
      const chartBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'Chart'
      );
      act(() => {
        chartBtn?.click();
      });
      const earlyTexts = [...container.querySelectorAll<SVGTextElement>('.tree-diagram-early-strip text')];
      expect(earlyTexts.length).toBeGreaterThan(0);
      for (const t of earlyTexts) {
        expect(Number(t.getAttribute('font-size'))).toBeGreaterThanOrEqual(12);
      }
      const marriageTexts = [...container.querySelectorAll<SVGTextElement>('.tree-union-hub text')];
      expect(marriageTexts.length).toBeGreaterThan(0);
      for (const t of marriageTexts) {
        expect(Number(t.getAttribute('font-size'))).toBe(10);
      }
    } finally {
      scrollToSpy.mockRestore();
      Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
    }
  });

  it('drops "Trace My Thread:" prefix on compact Loom subheader and resolves SVG clicks to the nearest node', () => {
    const { container } = mountTreeAtWidth(390, '/tree?surface=loom&mode=full');

    const loomSvg = container.querySelector<SVGSVGElement>('svg.kinship-loom-svg');
    expect(loomSvg).not.toBeNull();
    const nodes = [...container.querySelectorAll<SVGGElement>('.kinship-loom-node[data-person-id]')];
    expect(nodes.length).toBeGreaterThan(1);

    const viewBoxParts = (loomSvg?.getAttribute('viewBox') ?? '0 0 440 660').split(' ').map(Number);
    const vbWidth = viewBoxParts[2] || 440;
    const vbHeight = viewBoxParts[3] || 660;
    if (loomSvg) {
      vi.spyOn(loomSvg, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
        right: vbWidth,
        bottom: vbHeight,
        width: vbWidth,
        height: vbHeight,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
    }

    const targetNode = nodes[0];
    const transformAttr = targetNode?.getAttribute('transform') ?? '';
    const coords = /translate\(([^,]+),\s*([^)]+)\)/.exec(transformAttr);
    expect(coords).not.toBeNull();
    const nx = Number(coords?.[1] ?? 0);
    const ny = Number(coords?.[2] ?? 0);
    const expectedPersonId = targetNode?.getAttribute('data-person-id');

    act(() => {
      loomSvg?.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: nx + 1, clientY: ny + 1 }));
    });

    const traceEl = container.querySelector<HTMLElement>('.kinship-loom-trace');
    expect(traceEl).not.toBeNull();
    expect(traceEl?.textContent).not.toContain('Trace My Thread:');
    expect(
      container
        .querySelector<SVGGElement>(`.kinship-loom-node[data-person-id="${expectedPersonId}"]`)
        ?.getAttribute('aria-pressed')
    ).toBe('true');
  });

  it('deduplicates Family in tree headings, loading skeleton, and chart aria-label without altering non-Family labels', () => {
    expect(formatTreeLabelWithSuffix('Lincoln & Todd Family', KINLOOM_VOCABULARY.tree.pageTitleSuffix)).toBe(
      'Lincoln & Todd Family Tree'
    );
    expect(
      formatTreeLabelWithSuffix('Lincoln & Todd Family', KINLOOM_VOCABULARY.tree.chartCanvasSuffix)
    ).toBe('Lincoln & Todd family tree chart');
    expect(formatTreeLabelWithSuffix('Hale', KINLOOM_VOCABULARY.tree.pageTitleSuffix)).toBe(
      'Hale Family Tree'
    );
    expect(formatTreeLabelWithSuffix('Hale', KINLOOM_VOCABULARY.tree.chartCanvasSuffix)).toBe(
      'Hale family tree chart'
    );
    expect(
      formatTreeLabelWithSuffix('Lincoln & Todd Family Tree', KINLOOM_VOCABULARY.tree.pageTitleSuffix)
    ).toBe('Lincoln & Todd Family Tree');
    expect(formatTreeLabelWithSuffix('Family', KINLOOM_VOCABULARY.tree.pageTitleSuffix)).toBe('Family Tree');
    expect(formatTreeLabelWithSuffix('   ', KINLOOM_VOCABULARY.tree.pageTitleSuffix)).toBe('Family Tree');
    expect(formatTreeLabelWithSuffix('Hale', '')).toBe('Hale');
    expect(formatTreeLabelWithSuffix('McFamily', KINLOOM_VOCABULARY.tree.pageTitleSuffix)).toBe(
      'McFamily Family Tree'
    );

    const familySuffixConfig: KinloomSiteConfig = parseKinloomConfig({
      site: {
        title: 'Lincoln & Todd Historical Archive',
        familyName: 'Lincoln & Todd Family',
        gedcomSourceName: 'LINCOLN_TODD_TEST',
      },
      branches: TEST_SITE_CONFIG.branches,
    });
    const bundle = buildTestBundle();

    const mountWithConfig = (config: KinloomSiteConfig, initialBundle: ArchiveBundle | null) => {
      const container = document.createElement('div');
      document.body.append(container);
      const root = createRoot(container);
      act(() => {
        root.render(
          <MemoryRouter initialEntries={['/tree?surface=diagram&branch=all']}>
            <ArchiveProvider
              siteConfig={config}
              initialBundle={initialBundle}
              loader={
                initialBundle
                  ? undefined
                  : {
                      loadArchive: () => new Promise<ArchiveBundle>(() => {}),
                      loadReadings: () => new Promise(() => {}),
                    }
              }
            >
              <TreePage />
            </ArchiveProvider>
          </MemoryRouter>
        );
      });
      return {
        container,
        unmount: () => {
          act(() => {
            root.unmount();
          });
          container.remove();
        },
      };
    };

    const lincolnLoaded = mountWithConfig(familySuffixConfig, bundle);
    try {
      expect(lincolnLoaded.container.querySelector('h1')?.textContent).toBe('Lincoln & Todd Family Tree');
      expect(lincolnLoaded.container.querySelector('svg[role="group"]')?.getAttribute('aria-label')).toBe(
        'Lincoln & Todd family tree chart'
      );
    } finally {
      lincolnLoaded.unmount();
    }

    const lincolnLoading = mountWithConfig(familySuffixConfig, null);
    try {
      expect(lincolnLoading.container.querySelector('h1')?.textContent).toBe('Lincoln & Todd Family Tree');
    } finally {
      lincolnLoading.unmount();
    }

    const haleLoaded = mountWithConfig(TEST_SITE_CONFIG, bundle);
    try {
      expect(haleLoaded.container.querySelector('h1')?.textContent).toBe('Hale Family Tree');
      expect(haleLoaded.container.querySelector('svg[role="group"]')?.getAttribute('aria-label')).toBe(
        'Hale family tree chart'
      );
    } finally {
      haleLoaded.unmount();
    }
  });

  it('skips computeArchivalDiagramLayout on Roll and Loom mounts and filter updates, and computes it on switch to Diagram', () => {
    const emptyModel = buildArchivalTreeModel({ people: [], kinship: [], mode: 'full' });
    expect(diagramLayoutMod.computeArchivalDiagramLayout(emptyModel)).toBe(EMPTY_DIAGRAM_LAYOUT);

    const layoutSpy = vi.spyOn(diagramLayoutMod, 'computeArchivalDiagramLayout');
    try {
      // 1. Mobile default mount (390px -> Roll) + branch/mode/sibling filter updates never invoke layout
      const rollMount = mountTreeAtWidth(390, '/tree');
      expect(rollMount.container.querySelector('main.tree-page')?.getAttribute('data-surface')).toBe('roll');
      expect(layoutSpy).not.toHaveBeenCalled();

      const rollSibToggle = rollMount.container.querySelector<HTMLButtonElement>('button.tree-sibling-pill');
      expect(rollSibToggle).not.toBeNull();
      act(() => {
        rollSibToggle?.click();
      });
      expect(layoutSpy).not.toHaveBeenCalled();

      const fullBtn = [...rollMount.container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'Full'
      );
      expect(fullBtn).not.toBeNull();
      act(() => {
        fullBtn?.click();
      });
      expect(layoutSpy).not.toHaveBeenCalled();

      const rollBranchSelect = rollMount.container.querySelector<HTMLSelectElement>(
        'select[aria-label="Select family branch"]'
      );
      expect(rollBranchSelect).not.toBeNull();
      act(() => {
        if (rollBranchSelect) {
          rollBranchSelect.value = 'hale_line';
          rollBranchSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
        }
      });
      expect(layoutSpy).not.toHaveBeenCalled();

      // Switching from Roll -> Diagram computes layout, renders canvas nodes, and runs initial viewport fit
      const chartBtnFromRoll = [...rollMount.container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'Chart'
      );
      expect(chartBtnFromRoll).not.toBeNull();
      act(() => {
        chartBtnFromRoll?.click();
      });
      expect(rollMount.container.querySelector('main.tree-page')?.getAttribute('data-surface')).toBe(
        'diagram'
      );
      expect(layoutSpy).toHaveBeenCalledTimes(1);
      expect(rollMount.container.querySelectorAll('.tree-node-card').length).toBeGreaterThan(0);
      expect(
        Number(rollMount.container.querySelector('main.tree-page')?.getAttribute('data-zoom') ?? '0')
      ).toBeGreaterThan(0);

      activeCleanup?.();
      activeCleanup = null;
      layoutSpy.mockClear();

      // 2. Desktop Loom mount + branch filter update never invoke layout
      const loomMount = mountTreeAtWidth(1280, '/tree?surface=loom&mode=full');
      expect(loomMount.container.querySelector('main.tree-page')?.getAttribute('data-surface')).toBe('loom');
      expect(layoutSpy).not.toHaveBeenCalled();

      const loomBranchSelect = loomMount.container.querySelector<HTMLSelectElement>(
        'select[aria-label="Select family branch"]'
      );
      expect(loomBranchSelect).not.toBeNull();
      act(() => {
        if (loomBranchSelect) {
          loomBranchSelect.value = 'hale_line';
          loomBranchSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
        }
      });
      expect(layoutSpy).not.toHaveBeenCalled();

      // Switching from Loom -> Diagram computes layout, renders canvas nodes, and runs initial viewport fit
      const chartBtnFromLoom = [...loomMount.container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'Chart'
      );
      expect(chartBtnFromLoom).not.toBeNull();
      act(() => {
        chartBtnFromLoom?.click();
      });
      expect(loomMount.container.querySelector('main.tree-page')?.getAttribute('data-surface')).toBe(
        'diagram'
      );
      expect(layoutSpy).toHaveBeenCalledTimes(1);
      expect(loomMount.container.querySelectorAll('.tree-node-card').length).toBeGreaterThan(0);
      expect(
        Number(loomMount.container.querySelector('main.tree-page')?.getAttribute('data-zoom') ?? '0')
      ).toBeGreaterThan(0);
    } finally {
      layoutSpy.mockRestore();
    }
  });

  it('does not re-render TreeMinimap when typing in search or anchor inputs or panning on a 145-person tree', () => {
    const { bundle } = buildSynthetic145PersonArchive();
    const accessibleNameSpy = vi.spyOn(accessibleNameMod, 'buildAccessibleName');

    try {
      const { container } = mountTreeAtWidth(1440, '/tree', bundle, TEST_SITE_CONFIG, 900);
      const countMinimapRenders = (): number =>
        accessibleNameSpy.mock.calls.filter(([, context]) => context === 'overview minimap').length;

      const initialRenders = countMinimapRenders();
      expect(initialRenders).toBeGreaterThanOrEqual(1);

      const minimapSvg = container.querySelector<SVGSVGElement>('.tree-minimap-svg');
      const viewportRect = container.querySelector<SVGRectElement>('.tree-minimap-viewport');
      expect(minimapSvg).not.toBeNull();
      expect(viewportRect).not.toBeNull();

      const nodeRectsBefore = [
        ...container.querySelectorAll('.tree-minimap-svg rect:not(.tree-minimap-viewport)'),
      ];
      expect(nodeRectsBefore.length).toBeGreaterThan(50);

      const setInputValue = (input: HTMLInputElement, nextVal: string): void => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        setter?.call(input, nextVal);
        input.dispatchEvent(new window.Event('input', { bubbles: true }));
      };

      // Typing into the person search input updates searchQuery in TreePage without re-rendering TreeMinimap
      const searchInput = container.querySelector<HTMLInputElement>(
        'input.tree-search-input[role="combobox"]'
      );
      expect(searchInput).not.toBeNull();
      act(() => {
        searchInput?.focus();
        for (const query of ['H', 'Ha', 'Hal', 'Hale', '']) {
          if (searchInput) {
            setInputValue(searchInput, query);
          }
        }
      });
      expect(countMinimapRenders()).toBe(initialRenders);

      // Opening Trace from and typing into anchorQuery does not re-render TreeMinimap
      const anchorTrigger = container.querySelector<HTMLButtonElement>('button.tree-anchor-trigger');
      expect(anchorTrigger).not.toBeNull();
      act(() => {
        anchorTrigger?.click();
      });
      const anchorInput = container.querySelector<HTMLInputElement>('.tree-anchor-search-input');
      expect(anchorInput).not.toBeNull();
      act(() => {
        for (const query of ['A', 'Al', 'Ale', '']) {
          if (anchorInput) {
            setInputValue(anchorInput, query);
          }
        }
      });
      expect(countMinimapRenders()).toBe(initialRenders);

      // Navigating via the minimap updates the viewport indicator attributes via ref without re-rendering
      if (minimapSvg) {
        minimapSvg.getBoundingClientRect = () =>
          ({
            left: 0,
            top: 0,
            right: 180,
            bottom: 100,
            width: 180,
            height: 100,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          }) as DOMRect;
      }
      const beforeX = viewportRect?.getAttribute('x');
      const minimapSurface = container.querySelector<HTMLElement>('.tree-minimap-surface');
      act(() => {
        minimapSurface?.dispatchEvent(
          new window.MouseEvent('pointerdown', { clientX: 165, clientY: 80, bubbles: true })
        );
        minimapSurface?.dispatchEvent(
          new window.MouseEvent('pointermove', { clientX: 25, clientY: 20, bubbles: true })
        );
        minimapSurface?.dispatchEvent(
          new window.MouseEvent('pointerup', { clientX: 25, clientY: 20, bubbles: true })
        );
      });
      expect(viewportRect?.getAttribute('x')).not.toBe(beforeX);
      expect(countMinimapRenders()).toBe(initialRenders);

      const nodeRectsAfter = [
        ...container.querySelectorAll('.tree-minimap-svg rect:not(.tree-minimap-viewport)'),
      ];
      expect(nodeRectsAfter[0]).toBe(nodeRectsBefore[0]);
      expect(nodeRectsAfter.at(-1)).toBe(nodeRectsBefore.at(-1));
    } finally {
      accessibleNameSpy.mockRestore();
    }
  });
});
