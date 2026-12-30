/** @vitest-environment jsdom */
import type { ArchiveBundle, KinloomSiteConfig, KinshipEdge, Person, Place } from '@kinloom/core';
import { parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TreeKinshipPathBanner } from '../../components/tree/TreeKinshipPathBanner.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { buildArchivalTreeModel } from '../../lib/archivalTreeModel.js';
import {
  parseTreeKinshipPathParam,
  resolveTreeKinshipPath,
  type TreeKinshipPathHighlight,
} from '../../lib/tree/treeKinshipPath.js';
import { TreePage } from '../TreePage.js';
import {
  applyTreeFocusPlan,
  attachTreeBackgroundClickListener,
  reconcileTreeViewportLayout,
} from './treeFocusEffects.js';
import { buildNextTreeSearchParams, readInitialTreePreferences } from './treePageHelpers.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const TEST_SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Hale Historical Archive',
    familyName: 'Hale',
    gedcomSourceName: 'HALE_PATH_TEST',
  },
  theme: { accent: '#7a4612' },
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

function buildPathTestBundle(): ArchiveBundle {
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
    }),
    makePerson({
      id: 'p_eliza',
      slug: 'eliza-brent',
      full_name: 'Eliza Brent',
      lineage_group: 'ancestor',
      birth_year: 1794,
      death_year: 1870,
    }),
    makePerson({
      id: 'p_arthur',
      slug: 'arthur-hale',
      full_name: 'Arthur Hale',
      lineage_group: 'pivot_ancestor',
      birth_year: 1820,
      death_year: 1898,
    }),
    makePerson({
      id: 'p_clara',
      slug: 'clara-finch',
      full_name: 'Clara Finch',
      lineage_group: 'ancestor',
      birth_year: 1824,
      death_year: 1858,
    }),
    makePerson({
      id: 'p_henry',
      slug: 'henry-hale',
      full_name: 'Henry Hale',
      lineage_group: 'descendant',
      birth_year: 1846,
      death_year: 1922,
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
      id: 'p_living_redacted',
      slug: 'living-person',
      full_name: 'Living',
      lineage_group: 'descendant',
      is_living: true,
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
    ...['p_henry', 'p_sib_1', 'p_sib_2', 'p_sib_3', 'p_sib_4'].flatMap((cid): KinshipEdge[] => [
      { from: 'p_arthur', to: cid, relation: 'parent' },
      { from: 'p_clara', to: cid, relation: 'parent' },
    ]),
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

function LocationReadout() {
  const loc = useLocation();
  return <output data-testid="tree-location">{`${loc.pathname}${loc.search}`}</output>;
}

function mountTree(initialEntry: string, bundle = buildPathTestBundle()): { container: HTMLElement } {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <ArchiveProvider
          siteConfig={TEST_SITE_CONFIG}
          initialBundle={bundle}
          initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
          session={null}
        >
          <LocationReadout />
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

afterEach(() => {
  activeCleanup?.();
  activeCleanup = null;
});

describe('treeKinshipPath parsing, resolution, and /tree?path= highlighting (P0-36)', () => {
  it('parses and serializes ?path= query params cleanly', () => {
    expect(parseTreeKinshipPathParam(null)).toEqual([]);
    expect(parseTreeKinshipPathParam('   , , ')).toEqual([]);
    expect(parseTreeKinshipPathParam('p_thomas, p_arthur , p_thomas, henry-hale')).toEqual([
      'p_thomas',
      'p_arthur',
      'henry-hale',
    ]);

    const prefs = readInitialTreePreferences(new URLSearchParams('path=thomas-hale,arthur-hale'));
    expect(prefs.kinshipPathTokens).toEqual(['thomas-hale', 'arthur-hale']);

    const withPath = buildNextTreeSearchParams(new URLSearchParams(), {
      kinshipPath: ['thomas-hale', 'arthur-hale'],
    });
    expect(withPath.get('path')).toBe('thomas-hale,arthur-hale');

    const cleared = buildNextTreeSearchParams(withPath, { kinshipPath: null });
    expect(cleared.has('path')).toBe(false);
  });

  it('resolves IDs, slugs, spouse links, parent-child links, collapsed siblings, and invalid tokens gracefully', () => {
    const bundle = buildPathTestBundle();
    const model = buildArchivalTreeModel({
      people: bundle.people,
      kinship: bundle.kinship,
      branchFilter: null,
      defaultBranchId: 'hale_line',
      mode: 'full',
    });

    expect(resolveTreeKinshipPath({ tokens: ['p_thomas', 'p_arthur'], bundle: null, model })).toBeNull();
    expect(resolveTreeKinshipPath({ tokens: ['p_thomas'], bundle, model })).toBeNull();
    expect(resolveTreeKinshipPath({ tokens: ['missing_a', 'missing_b'], bundle, model })).toBeNull();
    expect(resolveTreeKinshipPath({ tokens: ['p_thomas', 'p_living_redacted'], bundle, model })).toBeNull();

    // Spouse-only link lights hubUnionIds without lighting busUnionIds
    const spousePath = resolveTreeKinshipPath({
      tokens: ['p_thomas', 'eliza-brent'],
      bundle,
      model,
    });
    expect(spousePath).not.toBeNull();
    expect(spousePath?.people.map((p) => p.id)).toEqual(['p_thomas', 'p_eliza']);
    expect(spousePath?.hubUnionIds.size).toBe(1);
    expect(spousePath?.busUnionIds.size).toBe(0);

    // Parent-child chain (mixed ID + slug + invalid token ignored) lights hubs and buses
    const lineagePath = resolveTreeKinshipPath({
      tokens: ['p_thomas', 'bogus_id', 'arthur-hale', 'p_sib_1'],
      bundle,
      model,
    });
    expect(lineagePath).not.toBeNull();
    expect(lineagePath?.people.map((p) => p.id)).toEqual(['p_thomas', 'p_arthur', 'p_sib_1']);
    expect(lineagePath?.busUnionIds.size).toBe(2);
    expect(lineagePath?.hubUnionIds.size).toBe(2);
    expect(lineagePath?.collapsedUnionIds.length).toBe(1);
    expect(lineagePath?.hasPersonOutsideModel).toBe(false);

    // Person outside active branch sets hasPersonOutsideModel
    const haleOnlyModel = buildArchivalTreeModel({
      people: bundle.people,
      kinship: bundle.kinship,
      branchFilter: 'hale_line',
      defaultBranchId: 'hale_line',
      mode: 'full',
    });
    const crossBranch = resolveTreeKinshipPath({
      tokens: ['p_thomas', 'owen-vance'],
      bundle,
      model: haleOnlyModel,
    });
    expect(crossBranch?.hasPersonOutsideModel).toBe(true);
  });

  it('highlights kinship path nodes and connecting edges on /tree?path=... and clears via Clear Path', async () => {
    const { container } = mountTree(
      '/tree?mode=full&focus=thomas-hale&path=thomas-hale,arthur-hale,henry-hale'
    );

    const banner = container.querySelector('[data-testid="tree-kinship-path-banner"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('Kinship path');
    expect(banner?.textContent).toContain('Thomas Hale → Henry Hale');
    expect(banner?.textContent).toContain('(3 people)');

    const svg = container.querySelector('svg[role="group"]');
    expect(svg?.classList.contains('has-selection')).toBe(true);

    // Exact path nodes carry data-kinship-path="true" and is-lit; off-path nodes do not
    for (const pid of ['p_thomas', 'p_arthur', 'p_henry']) {
      const node = container.querySelector(`[data-person-id="${pid}"]`);
      expect(node?.getAttribute('data-kinship-path')).toBe('true');
      expect(node?.classList.contains('is-lit')).toBe(true);
    }
    const offPathNode = container.querySelector('[data-person-id="p_clara"]');
    expect(offPathNode?.getAttribute('data-kinship-path')).toBeNull();
    expect(offPathNode?.classList.contains('is-lit')).toBe(false);

    // Connecting buses and child drops along the path are lit
    expect(container.querySelectorAll('.tree-bus-stem.is-lit').length).toBeGreaterThanOrEqual(2);
    expect(container.querySelectorAll('.tree-bus-drop.is-lit').length).toBeGreaterThanOrEqual(2);

    // Clicking Clear Path removes ?path=, hides the banner, and preserves focus spotlight
    const clearBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Clear Path'
    );
    expect(clearBtn).not.toBeUndefined();
    act(() => {
      clearBtn?.click();
    });

    expect(container.querySelector('[data-testid="tree-kinship-path-banner"]')).toBeNull();
    expect(container.querySelector('[data-testid="tree-location"]')?.textContent).not.toContain('path=');
    expect(container.querySelector('[data-kinship-path="true"]')).toBeNull();
  });

  it('auto-expands collapsed siblings and clears branch filter when ?path= references hidden relatives', () => {
    const { container } = mountTree('/tree?branch=hale_line&path=p_thomas,p_arthur,p_sib_1,p_vance_elder');

    // Branch filter reset to All Branches so Owen Vance appears, and Martha Hale's sibling tray expanded
    const loc = container.querySelector('[data-testid="tree-location"]')?.textContent;
    const renderedIds = [...container.querySelectorAll('[data-person-id]')].map((el) =>
      el.getAttribute('data-person-id')
    );
    expect({ loc, renderedIds }).toEqual({
      loc: '/tree?path=p_thomas%2Cp_arthur%2Cp_sib_1%2Cp_vance_elder',
      renderedIds: expect.arrayContaining(['p_vance_elder', 'p_sib_1']),
    });
    expect(
      container.querySelector('[data-person-id="p_vance_elder"]')?.getAttribute('data-kinship-path')
    ).toBe('true');
    expect(container.querySelector('[data-person-id="p_sib_1"]')?.getAttribute('data-kinship-path')).toBe(
      'true'
    );
    expect(container.querySelectorAll('.tree-hanging-rail').length).toBe(1);
  });

  it('highlights matching wedges on Fan surface and degrades gracefully on invalid ?path= values', async () => {
    const { container: invalidContainer } = mountTree('/tree?path=nonexistent-1,nonexistent-2');
    expect(invalidContainer.querySelector('[data-testid="tree-kinship-path-banner"]')).toBeNull();
    expect(invalidContainer.querySelector('svg[role="group"]')?.classList.contains('has-selection')).toBe(
      false
    );
    activeCleanup?.();
    activeCleanup = null;

    const { container: fanContainer } = mountTree(
      '/tree?surface=fan&anchor=henry-hale&path=henry-hale,arthur-hale,thomas-hale'
    );
    await vi.waitFor(() => {
      expect(fanContainer.querySelector('.fan-chart-shell')).not.toBeNull();
    });
    expect(fanContainer.querySelector('[data-testid="tree-kinship-path-banner"]')).not.toBeNull();
    expect(fanContainer.querySelectorAll('.is-path-lit').length).toBeGreaterThanOrEqual(2);
  });

  it('returns null from TreeKinshipPathBanner when given an empty people list', () => {
    const emptyPath: TreeKinshipPathHighlight = {
      people: [],
      personIds: new Set(),
      hubUnionIds: new Set(),
      busUnionIds: new Set(),
      collapsedUnionIds: [],
      hasPersonOutsideModel: false,
    };
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(<TreeKinshipPathBanner kinshipPath={emptyPath} onClearPath={() => {}} />);
    });
    expect(container.innerHTML).toBe('');
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('renders empty states cleanly on Fan and Diagram when archive has zero people', () => {
    const emptyBundle: ArchiveBundle = {
      ...buildPathTestBundle(),
      people: [],
      kinship: [],
    };
    const { container } = mountTree('/tree?surface=fan', emptyBundle);
    expect(container.textContent).toContain('Your family tree is ready for its first branch');
    activeCleanup?.();
    activeCleanup = null;

    const { container: branchEmpty } = mountTree('/tree?branch=unknown_branch');
    expect(branchEmpty.textContent).toContain('No people appear in this branch view.');
    const showAllBtn = [...branchEmpty.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Show All Branches'
    );
    expect(showAllBtn).not.toBeUndefined();
    act(() => {
      showAllBtn?.click();
    });
    expect(branchEmpty.querySelector('[data-testid="tree-location"]')?.textContent).not.toContain(
      'branch=unknown_branch'
    );
  });

  it('keeps kinship path banner clicks from clearing selection and handles background click / null bundle safely', () => {
    const container = document.createElement('div');
    const banner = document.createElement('section');
    banner.className = 'tree-kinship-path-banner';
    const bg = document.createElement('div');
    container.append(banner, bg);
    document.body.append(container);

    const onClear = vi.fn();
    const didDrag = { current: false };
    const detach = attachTreeBackgroundClickListener(container, didDrag, onClear);

    banner.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onClear).not.toHaveBeenCalled();

    didDrag.current = true;
    bg.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onClear).not.toHaveBeenCalled();

    didDrag.current = false;
    bg.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onClear).toHaveBeenCalledTimes(1);

    detach();
    container.remove();

    // Null bundle early-return guard
    const setBranchFilter = vi.fn();
    reconcileTreeViewportLayout({
      bundle: null,
      activeAnchorPerson: null,
      defaultBranchId: 'hale_line',
      fullPeopleById: new Map(),
      searchParams: new URLSearchParams(),
      branchFilter: 'all',
      mode: 'full',
      maxGenerations: null,
      model: buildArchivalTreeModel({
        people: [],
        kinship: [],
        branchFilter: null,
        defaultBranchId: 'hale_line',
        mode: 'full',
      }),
      surface: 'diagram',
      expandedUnionIds: new Set(),
      diagramLayout: {
        nodes: [],
        byId: new Map(),
        hubs: [],
        buses: [],
        hangingRails: [],
        siblingToggles: [],
        earlyLossStrips: [],
        genBands: [],
        bounds: { minX: 0, maxX: 0, minY: 0, maxY: 0 },
      },
      appliedFocusSlugRef: { current: null },
      hasPendingSearchCommits: () => false,
      pendingFocusPersonIdRef: { current: null },
      pendingAnimateRef: { current: false },
      prevAnchorIdRef: { current: null },
      lastFitKeyRef: { current: null },
      setBranchFilter,
      setMode: vi.fn(),
      setSelectedPersonId: vi.fn(),
      setExpandedUnionIds: vi.fn(),
      handleFocusAndCenterPerson: vi.fn(),
      centerDiagramOnPerson: vi.fn(() => false),
      applyInitialViewport: vi.fn(),
    });
    expect(setBranchFilter).not.toHaveBeenCalled();

    const bundle = buildPathTestBundle();
    const model = buildArchivalTreeModel({
      people: bundle.people,
      kinship: bundle.kinship,
      branchFilter: 'hale_line',
      defaultBranchId: 'hale_line',
      mode: 'full',
      maxGenerations: 1,
    });
    const commit = vi.fn();
    const setMaxGen = vi.fn();
    const setExpanded = vi.fn();
    const setMode = vi.fn();
    const martha = bundle.people.find((p) => p.id === 'p_sib_1');
    const owen = bundle.people.find((p) => p.id === 'p_vance_elder');
    expect(martha).toBeDefined();
    expect(owen).toBeDefined();
    if (martha && owen) {
      applyTreeFocusPlan({
        person: martha,
        model,
        branchFilter: 'hale_line',
        defaultBranchId: 'hale_line',
        mode: 'full',
        maxGenerations: 1,
        setBranchFilter,
        setMode,
        setMaxGenerations: setMaxGen,
        commitTreeSearchParams: commit,
        setExpandedUnionIds: setExpanded,
      });
      expect(setMaxGen).toHaveBeenCalledWith(null);
      expect(setExpanded).toHaveBeenCalled();

      applyTreeFocusPlan({
        person: owen,
        model,
        branchFilter: 'hale_line',
        defaultBranchId: 'hale_line',
        mode: 'spine',
        maxGenerations: null,
        setBranchFilter,
        setMode,
        setMaxGenerations: setMaxGen,
        commitTreeSearchParams: commit,
        setExpandedUnionIds: setExpanded,
      });
      expect(setBranchFilter).toHaveBeenCalledWith('all');
    }
  });

  it('exercises spouse hub path highlighting, sibling collapse toggle, and cross-branch anchor clearing', () => {
    // 1. Spouse link between Arthur and Clara lights the union hub, and toggling sibling group expands & collapses
    const { container } = mountTree('/tree?path=p_arthur,p_clara');
    expect(container.querySelector('[data-testid="tree-kinship-path-banner"]')).not.toBeNull();
    expect(container.querySelectorAll('.tree-union-hub.is-lit').length).toBeGreaterThanOrEqual(1);

    const sibToggle = container.querySelector<SVGGElement>('[data-sibling-toggle-union-id]');
    expect(sibToggle).not.toBeNull();
    act(() => {
      sibToggle?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelectorAll('.tree-hanging-rail').length).toBe(1);
    act(() => {
      container
        .querySelector<SVGGElement>('[data-sibling-toggle-union-id]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelectorAll('.tree-hanging-rail').length).toBe(0);

    // Keyboard select person (Enter) and then Escape clears focus
    const arthurNode = container.querySelector<SVGGElement>('[data-person-id="p_arthur"]');
    expect(arthurNode).not.toBeNull();
    act(() => {
      arthurNode?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(container.querySelector('[data-testid="tree-location"]')?.textContent).toContain(
      'focus=arthur-hale'
    );
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[data-testid="tree-location"]')?.textContent).not.toContain(
      'focus=arthur-hale'
    );
    activeCleanup?.();
    activeCleanup = null;

    // 2. Switching to Vance Line while anchored on Henry Hale clears the custom anchor
    const { container: branchContainer } = mountTree('/tree?anchor=henry-hale');
    const branchSelect = [...branchContainer.querySelectorAll<HTMLSelectElement>('select')].find((sel) =>
      [...sel.options].some((opt) => opt.value === 'vance_line')
    );
    expect(branchSelect).not.toBeUndefined();
    act(() => {
      if (branchSelect) {
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
        setter?.call(branchSelect, 'vance_line');
        branchSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    const nextLoc = branchContainer.querySelector('[data-testid="tree-location"]')?.textContent ?? '';
    expect(nextLoc).toContain('branch=vance_line');
    expect(nextLoc).not.toContain('anchor=henry-hale');
  });
});
