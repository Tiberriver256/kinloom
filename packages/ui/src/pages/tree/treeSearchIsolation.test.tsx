/** @vitest-environment jsdom */
import type { ArchiveBundle, KinloomSiteConfig, Person } from '@kinloom/core';
import { parseKinloomConfig } from '@kinloom/core';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as explorerTopBarStateMod from '../../components/topBar/useExplorerTopBarState.js';
import { TreeAnchorPicker, type TreeAnchorPickerProps } from '../../components/tree/TreeAnchorPicker.js';
import { TreePersonSearch, type TreePersonSearchProps } from '../../components/tree/TreePersonSearch.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import type { TreeSearchCandidate } from '../../lib/archivalTreeModel.js';
import * as archivalTreeModelMod from '../../lib/archivalTreeModel.js';
import * as personPortraitMod from '../../lib/personPortrait.js';
import * as treeTypesMod from '../../lib/tree/types.js';
import * as vocabularyMod from '../../lib/vocabulary.js';
import { TreePage } from '../TreePage.js';
import * as treeFocusEffectsMod from './treeFocusEffects.js';
import * as useTreeDerivedModelMod from './useTreeDerivedModel.js';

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
    { id: 'hale_line', label: 'Hale Line', supportsDirectMode: true },
    { id: 'vance_line', label: 'Vance Line', supportsDirectMode: false },
  ],
});

function makePerson(
  overrides: Partial<Person> & { readonly id: string; readonly full_name: string }
): Person {
  const parts = overrides.full_name.split(' ');
  const givenName = overrides.given_name ?? parts[0] ?? overrides.full_name;
  const surname = overrides.surname ?? parts.slice(1).join(' ');
  return {
    slug: overrides.id.replace(/_/g, '-'),
    given_name: givenName,
    surname,
    alt_names: [],
    sex: 'F',
    birth_edtf: overrides.birth_year ? String(overrides.birth_year) : '',
    birth_year: 1850,
    death_edtf: overrides.death_year ? String(overrides.death_year) : '',
    death_year: 1920,
    is_living: false,
    branch: 'hale_line',
    lineage_group: 'ancestor',
    portrait_url: null,
    event_count: 2,
    primary_place_id: null,
    ...overrides,
  };
}

function buildTestBundle(): ArchiveBundle {
  const people: Person[] = [
    makePerson({
      id: 'p_thomas',
      slug: 'thomas-hale',
      full_name: 'Thomas Hale',
      sex: 'M',
      birth_year: 1810,
      death_year: 1882,
      lineage_group: 'ancestor',
    }),
    makePerson({
      id: 'p_clara',
      slug: 'clara-mercer',
      full_name: 'Clara Mercer',
      sex: 'F',
      birth_year: 1814,
      death_year: 1890,
      lineage_group: 'ancestor',
    }),
    makePerson({
      id: 'p_henry',
      slug: 'henry-hale',
      full_name: 'Henry Hale',
      sex: 'M',
      birth_year: 1842,
      death_year: 1915,
      lineage_group: 'pivot_ancestor',
    }),
    makePerson({
      id: 'p_eleanor',
      slug: 'eleanor-vance',
      full_name: 'Eleanor Vance',
      sex: 'F',
      birth_year: 1846,
      death_year: 1921,
      branch: 'vance_line',
      lineage_group: 'collateral',
    }),
    makePerson({
      id: 'p_samuel',
      slug: 'samuel-hale',
      full_name: 'Samuel Hale',
      sex: 'M',
      birth_year: 1872,
      death_year: 1948,
      lineage_group: 'descendant',
    }),
  ];

  return {
    meta: {
      build_mode: 'public',
      generated_at: '2026-01-01T00:00:00Z',
      counts: {
        people: people.length,
        living_redacted: 0,
        places: 0,
        events: 0,
        residence_spans: 0,
        sources: 0,
        media: 0,
        narratives: 0,
      },
    },
    people,
    places: [],
    events: [],
    residence_spans: [],
    place_ancestors: {},
    sources: [],
    media: [],
    narratives: [],
    kinship: [
      { from: 'p_thomas', to: 'p_clara', relation: 'spouse' },
      { from: 'p_thomas', to: 'p_henry', relation: 'parent' },
      { from: 'p_clara', to: 'p_henry', relation: 'parent' },
      { from: 'p_henry', to: 'p_eleanor', relation: 'spouse' },
      { from: 'p_henry', to: 'p_samuel', relation: 'parent' },
      { from: 'p_eleanor', to: 'p_samuel', relation: 'parent' },
    ],
  };
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
}

function makeCandidate(person: Person): TreeSearchCandidate {
  return {
    person,
    lifespanLabel: `${person.birth_year ?? '?'}-${person.death_year ?? '?'}`,
    branchId: person.branch ?? 'hale_line',
    branchLabel: 'Hale Line',
    genLabel: 'G1',
    isCollapsed: false,
    isOutsideCurrentMode: false,
    isOutsideCurrentBranch: false,
  };
}

const TrackedTreePersonSearch = vi.fn((props: TreePersonSearchProps) => TreePersonSearch(props));
const TrackedTreeAnchorPicker = vi.fn((props: TreeAnchorPickerProps) => TreeAnchorPicker(props));

const TrackedPersonSearchComponent: React.FC<TreePersonSearchProps> = (props) =>
  TrackedTreePersonSearch(props);
const TrackedAnchorPickerComponent: React.FC<TreeAnchorPickerProps> = (props) =>
  TrackedTreeAnchorPicker(props);

interface SearchRenderHarnessProps {
  readonly candidates: readonly TreeSearchCandidate[];
  readonly activeAnchor: Person | null;
}

const SearchRenderHarness: React.FC<SearchRenderHarnessProps> = ({ candidates, activeAnchor }) => {
  const [personQuery, setPersonQuery] = useState('');
  const [anchorQuery, setAnchorQuery] = useState('');
  return (
    <div>
      <TrackedPersonSearchComponent
        query={personQuery}
        onQueryChange={setPersonQuery}
        candidates={candidates}
        onSelectCandidate={() => {}}
        mobileOpen={false}
        onMobileOpenChange={() => {}}
      />
      <TrackedAnchorPickerComponent
        activeAnchor={activeAnchor}
        query={anchorQuery}
        onQueryChange={setAnchorQuery}
        candidates={candidates}
        onSelectAnchor={() => {}}
        onResetAnchor={() => {}}
      />
    </div>
  );
};

describe('Tree search state isolation and single-pass input rendering', () => {
  let activeCleanup: (() => void) | null = null;

  afterEach(() => {
    activeCleanup?.();
    activeCleanup = null;
    vi.restoreAllMocks();
  });

  it('triggers zero sibling re-renders and zero layout/branch reconciliations while typing in TreePersonSearch', async () => {
    const bundle = buildTestBundle();
    const derivedModelSpy = vi.spyOn(useTreeDerivedModelMod, 'useTreeDerivedModel');
    const shellRenderSpy = vi.spyOn(vocabularyMod, 'formatTreeLabelWithSuffix');
    const topBarStateSpy = vi.spyOn(explorerTopBarStateMod, 'useExplorerTopBarState');
    const drawerPortraitSpy = vi.spyOn(personPortraitMod, 'resolvePersonPortraitUrl');
    const reconcileSpy = vi.spyOn(treeFocusEffectsMod, 'reconcileTreeViewportLayout');
    const resolveAnchorBranchSpy = vi.spyOn(archivalTreeModelMod, 'resolveAnchorBranchFilter');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    activeCleanup = () => {
      act(() => {
        root.unmount();
      });
      container.remove();
      document.documentElement.classList.remove('tree-viewport-lock');
    };

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/tree?branch=hale_line']}>
          <ArchiveProvider siteConfig={TEST_SITE_CONFIG} initialBundle={bundle} session={null}>
            <TreePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    // Open TreeFocusDrawer so it is mounted while typing in search
    const firstCard = container.querySelector<SVGGElement>('.tree-node-card');
    expect(firstCard).not.toBeNull();
    await act(async () => {
      firstCard?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      await vi.dynamicImportSettled();
    });
    await vi.waitFor(() => {
      expect(container.querySelector('.tree-focus-drawer')).not.toBeNull();
    });

    const searchInput = container.querySelector<HTMLInputElement>('input.tree-search-input');
    expect(searchInput).not.toBeNull();

    const derivedBefore = derivedModelSpy.mock.calls.length;
    const shellBefore = shellRenderSpy.mock.calls.length;
    const topBarBefore = topBarStateSpy.mock.calls.length;
    const drawerBefore = drawerPortraitSpy.mock.calls.length;
    const reconcileBefore = reconcileSpy.mock.calls.length;
    const resolveAnchorBefore = resolveAnchorBranchSpy.mock.calls.length;

    act(() => {
      searchInput?.focus();
    });

    for (const nextQuery of ['h', 'ha', 'hal', 'hale']) {
      act(() => {
        if (searchInput) {
          setInputValue(searchInput, nextQuery);
        }
      });
    }

    // Sibling components and page shell performed zero re-renders during typing
    expect(derivedModelSpy.mock.calls.length).toBe(derivedBefore);
    expect(shellRenderSpy.mock.calls.length).toBe(shellBefore);
    expect(topBarStateSpy.mock.calls.length).toBe(topBarBefore);
    expect(drawerPortraitSpy.mock.calls.length).toBe(drawerBefore);
    expect(reconcileSpy.mock.calls.length).toBe(reconcileBefore);
    expect(resolveAnchorBranchSpy.mock.calls.length).toBe(resolveAnchorBefore);

    // Search results updated and mobile Options badge reflects active branch + non-empty search query = 2
    const options = container.querySelectorAll('[role="option"]');
    expect(options.length).toBeGreaterThan(0);
    const badge = container.querySelector('.tree-filters-badge');
    expect(badge?.getAttribute('data-active-count')).toBe('2');
  });

  it('triggers zero TreeFanChart, sibling re-renders, or reconciliations while typing in TreeAnchorPicker', async () => {
    const bundle = buildTestBundle();
    const derivedModelSpy = vi.spyOn(useTreeDerivedModelMod, 'useTreeDerivedModel');
    const shellRenderSpy = vi.spyOn(vocabularyMod, 'formatTreeLabelWithSuffix');
    const topBarStateSpy = vi.spyOn(explorerTopBarStateMod, 'useExplorerTopBarState');
    const fanLifespanSpy = vi.spyOn(treeTypesMod, 'formatCardLifespan');
    const reconcileSpy = vi.spyOn(treeFocusEffectsMod, 'reconcileTreeViewportLayout');
    const resolveAnchorBranchSpy = vi.spyOn(archivalTreeModelMod, 'resolveAnchorBranchFilter');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    activeCleanup = () => {
      act(() => {
        root.unmount();
      });
      container.remove();
      document.documentElement.classList.remove('tree-viewport-lock');
    };

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/tree?surface=fan&branch=hale_line&anchor=henry-hale']}>
          <ArchiveProvider siteConfig={TEST_SITE_CONFIG} initialBundle={bundle} session={null}>
            <TreePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    await vi.waitFor(() => {
      expect(container.querySelector('.tree-anchor-trigger')).not.toBeNull();
      expect(container.querySelector('svg')).not.toBeNull();
    });

    const trigger = container.querySelector<HTMLButtonElement>('.tree-anchor-trigger');
    act(() => {
      trigger?.click();
    });

    const anchorInput = container.querySelector<HTMLInputElement>('input.tree-anchor-search-input');
    expect(anchorInput).not.toBeNull();

    const derivedBefore = derivedModelSpy.mock.calls.length;
    const shellBefore = shellRenderSpy.mock.calls.length;
    const topBarBefore = topBarStateSpy.mock.calls.length;
    const fanLifespanBefore = fanLifespanSpy.mock.calls.length;
    const reconcileBefore = reconcileSpy.mock.calls.length;
    const resolveAnchorBefore = resolveAnchorBranchSpy.mock.calls.length;

    for (const nextQuery of ['c', 'cl', 'cla', 'clara']) {
      act(() => {
        if (anchorInput) {
          setInputValue(anchorInput, nextQuery);
        }
      });
    }

    expect(derivedModelSpy.mock.calls.length).toBe(derivedBefore);
    expect(shellRenderSpy.mock.calls.length).toBe(shellBefore);
    expect(topBarStateSpy.mock.calls.length).toBe(topBarBefore);
    expect(fanLifespanSpy.mock.calls.length).toBe(fanLifespanBefore);
    expect(reconcileSpy.mock.calls.length).toBe(reconcileBefore);
    expect(resolveAnchorBranchSpy.mock.calls.length).toBe(resolveAnchorBefore);

    const options = [...container.querySelectorAll('[role="option"]')];
    expect(options.some((opt) => opt.textContent?.includes('Clara Mercer'))).toBe(true);
  });

  it('completes query changes in one render pass and resets keyboard selection to index 0 in TreePersonSearch and TreeAnchorPicker', () => {
    const bundle = buildTestBundle();
    const candidates = bundle.people.map(makeCandidate);
    TrackedTreePersonSearch.mockClear();
    TrackedTreeAnchorPicker.mockClear();

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    activeCleanup = () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    };

    act(() => {
      root.render(<SearchRenderHarness candidates={candidates} activeAnchor={bundle.people[0] ?? null} />);
    });

    // 1. TreePersonSearch: focus, ArrowDown to index 1, then type -> 1 render pass and resets to index 0
    const personInput = container.querySelector<HTMLInputElement>('input.tree-search-input');
    expect(personInput).not.toBeNull();
    act(() => {
      personInput?.focus();
    });
    act(() => {
      personInput?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    const personOptionsAfterArrow = container.querySelectorAll('.tree-search-desktop [role="option"]');
    expect(personOptionsAfterArrow[1]?.getAttribute('aria-selected')).toBe('true');

    const personRendersBeforeTyping = TrackedTreePersonSearch.mock.calls.length;
    act(() => {
      if (personInput) {
        setInputValue(personInput, 'h');
      }
    });
    expect(TrackedTreePersonSearch.mock.calls.length - personRendersBeforeTyping).toBe(1);
    expect(
      container.querySelectorAll('.tree-search-desktop [role="option"]')[0]?.getAttribute('aria-selected')
    ).toBe('true');

    // Navigate down on 'h', type 'ha', then backspace to 'h' -> still resets to index 0 in 1 pass each
    act(() => {
      personInput?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(
      container.querySelectorAll('.tree-search-desktop [role="option"]')[1]?.getAttribute('aria-selected')
    ).toBe('true');

    const beforeHa = TrackedTreePersonSearch.mock.calls.length;
    act(() => {
      if (personInput) {
        setInputValue(personInput, 'ha');
      }
    });
    expect(TrackedTreePersonSearch.mock.calls.length - beforeHa).toBe(1);
    expect(
      container.querySelectorAll('.tree-search-desktop [role="option"]')[0]?.getAttribute('aria-selected')
    ).toBe('true');

    const beforeBackspace = TrackedTreePersonSearch.mock.calls.length;
    act(() => {
      if (personInput) {
        setInputValue(personInput, 'h');
      }
    });
    expect(TrackedTreePersonSearch.mock.calls.length - beforeBackspace).toBe(1);
    expect(
      container.querySelectorAll('.tree-search-desktop [role="option"]')[0]?.getAttribute('aria-selected')
    ).toBe('true');

    // 2. TreeAnchorPicker: open popover, ArrowDown to index 1, then type -> 1 render pass and resets to index 0
    const anchorTrigger = container.querySelector<HTMLButtonElement>('.tree-anchor-trigger');
    act(() => {
      anchorTrigger?.click();
    });
    const anchorInput = container.querySelector<HTMLInputElement>('input.tree-anchor-search-input');
    expect(anchorInput).not.toBeNull();
    act(() => {
      anchorInput?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(
      container.querySelectorAll('.tree-anchor-popover [role="option"]')[1]?.getAttribute('aria-selected')
    ).toBe('true');

    const anchorRendersBeforeTyping = TrackedTreeAnchorPicker.mock.calls.length;
    act(() => {
      if (anchorInput) {
        setInputValue(anchorInput, 'c');
      }
    });
    expect(TrackedTreeAnchorPicker.mock.calls.length - anchorRendersBeforeTyping).toBe(1);
    expect(
      container.querySelectorAll('.tree-anchor-popover [role="option"]')[0]?.getAttribute('aria-selected')
    ).toBe('true');
  });
});
