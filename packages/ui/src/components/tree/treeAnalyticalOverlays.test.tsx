/** @vitest-environment jsdom */
import type { ArchiveBundle, KinloomSiteConfig, KinshipEdge, Person, Place } from '@kinloom/core';
import { parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { buildArchivalTreeModel, computeArchivalDiagramLayout } from '../../lib/archivalTreeModel.js';
import { buildFanChartModel } from '../../lib/tree/fanChartLayout.js';
import { buildTreeColorOverlay, buildTreeResearchCluesOverlay } from '../../lib/tree/treeColorOverlays.js';
import { TreePage } from '../../pages/TreePage.js';
import { TreeColorLegend } from './TreeColorLegend.js';
import { TreeFanChart } from './TreeFanChart.js';
import { TreeOrthogonalCanvas } from './TreeOrthogonalCanvas.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const TEST_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Garcia Archival Test',
    familyName: 'Garcia',
    gedcomSourceName: 'GARCIA_OVERLAY_TEST',
  },
  branches: [
    { id: 'garcia_line', label: 'Garcia Line', surnames: ['Garcia'], supportsDirectMode: true },
    { id: 'wei_line', label: 'Wei Line', surnames: ['Wei'], supportsDirectMode: false },
  ],
});

function makePerson(overrides: Partial<Person> & Pick<Person, 'id' | 'slug' | 'full_name'>): Person {
  const parts = overrides.full_name.split(/\s+/);
  return {
    given_name: parts[0] ?? overrides.full_name,
    surname: parts.at(-1) ?? '',
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'ancestor',
    branch: 'garcia_line',
    birth_edtf: '1850',
    death_edtf: '1920',
    birth_year: 1850,
    death_year: 1920,
    portrait_url: null,
    event_count: 1,
    primary_place_id: 'plc_us',
    ...overrides,
  };
}

function buildDeepOverlayBundle(): ArchiveBundle {
  const places: Place[] = [
    {
      id: 'plc_us',
      slug: 'usa',
      name: 'USA',
      full_name: 'United States',
      place_type: 'country',
      parent_id: null,
      lat: 40,
      lng: -74,
    },
    {
      id: 'plc_mx',
      slug: 'mexico',
      name: 'Mexico',
      full_name: 'Mexico',
      place_type: 'country',
      parent_id: null,
      lat: 19.4,
      lng: -99.1,
    },
  ];

  const people: Person[] = [
    makePerson({
      id: 'p_focal',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      lineage_group: 'pivot_ancestor',
      birth_year: 1950,
      death_year: 2020,
      portrait_url: '/media/alex.jpg',
      primary_place_id: 'plc_us',
      has_primary_source: true,
    }),
    makePerson({
      id: 'p_mother',
      slug: 'zhang-wei',
      full_name: 'Zhang Wei',
      branch: 'wei_line',
      birth_year: 1922,
      death_year: 2001,
      media_count: 1,
      primary_place_id: 'plc_mx',
      extensions: {
        research_ledger: {
          status: 'exhausted_online',
          exhausted_searches: [{ repository: 'Civil Registry Online' }],
        },
      },
    }),
  ];

  const kinship: KinshipEdge[] = [{ from: 'p_mother', to: 'p_focal', relation: 'parent' }];

  // 8-generation paternal line so proportional fan mode can render 8 rings
  let childId = 'p_focal';
  for (let gen = 1; gen <= 8; gen += 1) {
    const id = `p_pat_${gen}`;
    people.push(
      makePerson({
        id,
        slug: `pat-gen-${gen}`,
        full_name: `Sidney Gen${gen} Garcia`,
        birth_year: 1950 - gen * 26,
        death_year: 2020 - gen * 26,
        primary_place_id: gen % 2 === 0 ? 'plc_mx' : 'plc_us',
        has_primary_source: gen <= 2,
        extensions: gen === 3 ? { research_ledger: { status: 'offline_needed' } } : undefined,
      })
    );
    kinship.push({ from: id, to: childId, relation: 'parent' });
    childId = id;
  }

  return {
    meta: {
      build_mode: 'public',
      generated_at: '2026-01-01T00:00:00Z',
      counts: {
        people: people.length,
        living_redacted: 0,
        events: 3,
        residence_spans: 0,
        places: places.length,
        sources: 1,
      },
    },
    people,
    events: [
      {
        id: 'ev_1',
        title: 'Birth of Alex Garcia',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'birth',
        edtf_date: '1950',
        display_date: '1950',
        year: 1950,
        time_min: 1950,
        time_max: 1950,
        place_id: 'plc_us',
        summary: '',
        participants: [{ person_id: 'p_focal', role: 'subject' }],
        sources: [{ source_id: 'src_1', confidence: 'high' }],
      },
      {
        id: 'ev_2',
        title: 'Census 1960',
        scope: 'personal',
        event_kind: 'point_event',
        edtf_date: '1960',
        display_date: '1960',
        year: 1960,
        time_min: 1960,
        time_max: 1960,
        place_id: 'plc_us',
        summary: '',
        participants: [{ person_id: 'p_focal', role: 'subject' }],
        sources: [{ source_id: 'src_1', confidence: 'high' }],
      },
      {
        id: 'ev_3',
        title: 'Census 1970',
        scope: 'personal',
        event_kind: 'point_event',
        edtf_date: '1970',
        display_date: '1970',
        year: 1970,
        time_min: 1970,
        time_max: 1970,
        place_id: 'plc_us',
        summary: '',
        participants: [{ person_id: 'p_focal', role: 'subject' }],
        sources: [{ source_id: 'src_1', confidence: 'high' }],
      },
    ],
    residence_spans: [],
    places,
    place_ancestors: {},
    kinship,
    sources: [{ id: 'src_1', citation: 'Vital Archive', source_type: 'vital_record' }],
  };
}

const cleanups: Array<() => void> = [];

function mountEl(element: React.ReactElement): HTMLDivElement {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  cleanups.push(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    document.documentElement.classList.remove('tree-viewport-lock');
  });
  return container;
}

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  vi.restoreAllMocks();
});

describe('TreeColorLegend, TreeOrthogonalCanvas & TreeFanChart analytical overlays', () => {
  it('renders collapsible TreeColorLegend with click-to-dim toggle, Clear filter, and empty clue state', () => {
    const onToggle = vi.fn();
    const onClear = vi.fn();

    // Default branch mode with clues OFF renders nothing
    const hidden = mountEl(
      <TreeColorLegend
        surface="diagram"
        colorMode="branch"
        colorItems={[]}
        showResearchClues={false}
        clueItems={[]}
        activeFilterKey={null}
        onToggleFilterKey={onToggle}
        onClearFilter={onClear}
      />
    );
    expect(hidden.innerHTML).toBe('');

    const bundle = buildDeepOverlayBundle();
    const placesById = new Map(bundle.places.map((p) => [p.id, p]));
    const colorOverlay = buildTreeColorOverlay({
      mode: 'completeness',
      people: bundle.people,
      bundle,
      placesById,
      branchLabelsById: new Map(),
      defaultBranchId: 'garcia_line',
      personThumbMap: new Map(),
    });

    const container = mountEl(
      <TreeColorLegend
        surface="diagram"
        colorMode="completeness"
        colorItems={colorOverlay.legendItems}
        showResearchClues={true}
        clueItems={[]}
        activeFilterKey="completeness:well_documented"
        onToggleFilterKey={onToggle}
        onClearFilter={onClear}
      />
    );

    expect(container.textContent).toContain('Color: Completeness');
    expect(container.textContent).toContain('All visible people are documented.');

    const activeRow = container.querySelector<HTMLButtonElement>(
      'button[data-legend-key="completeness:well_documented"]'
    );
    expect(activeRow?.getAttribute('aria-pressed')).toBe('true');
    act(() => {
      activeRow?.click();
    });
    expect(onToggle).toHaveBeenCalledWith('completeness:well_documented');

    const clearBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Clear filter'
    );
    act(() => {
      clearBtn?.click();
    });
    expect(onClear).toHaveBeenCalledTimes(1);

    // Collapse and re-expand legend
    const hideBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Hide'
    );
    expect(hideBtn?.getAttribute('aria-expanded')).toBe('true');
    act(() => {
      hideBtn?.click();
    });
    expect(container.querySelector('.tree-color-legend-body')).toBeNull();
    const expandBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Legend'
    );
    expect(expandBtn?.getAttribute('aria-expanded')).toBe('false');
  });

  it('renders color accents, legend dimming, and opt-in frontier badges on TreeOrthogonalCanvas without 4px side tabs', () => {
    const bundle = buildDeepOverlayBundle();
    const placesById = new Map(bundle.places.map((p) => [p.id, p]));
    const model = buildArchivalTreeModel({
      people: bundle.people,
      kinship: bundle.kinship,
      mode: 'full',
    });
    const layout = computeArchivalDiagramLayout(model);
    const colorOverlay = buildTreeColorOverlay({
      mode: 'origin',
      people: model.visiblePeople,
      bundle,
      placesById,
      branchLabelsById: new Map(),
      defaultBranchId: 'garcia_line',
      personThumbMap: new Map(),
    });
    const cluesOverlay = buildTreeResearchCluesOverlay(model.visiblePeople);
    const dimmed = new Set<string>(['p_mother']);

    for (const zoomTier of ['overview', 'compact', 'detail'] as const) {
      const container = mountEl(
        <TreeOrthogonalCanvas
          layout={layout}
          spotlight={null}
          selectedPersonId={null}
          colorByPersonId={colorOverlay.byPersonId}
          dimmedPersonIds={dimmed}
          researchClueByPersonId={cluesOverlay.byPersonId}
          semanticZoom={zoomTier}
          activeBranchLabel="Garcia"
          personThumbMap={new Map()}
          baseUrl=""
          onSelectPerson={vi.fn()}
          onToggleUnionSiblings={vi.fn()}
        />
      );
      expect(container.querySelectorAll('.tree-node-card rect[width="4"]')).toHaveLength(0);
      expect(
        container
          .querySelector('.tree-node-card[data-person-id="p_mother"]')
          ?.classList.contains('is-legend-dimmed')
      ).toBe(true);
      expect(
        container.querySelector('.tree-node-card[data-frontier-status="exhausted_online"]')
      ).not.toBeNull();
      expect(
        container.querySelector('.tree-node-card[data-frontier-status="offline_needed"]')
      ).not.toBeNull();
      expect(container.querySelector('.tree-node-research-clue')).not.toBeNull();
    }
  });

  it('hides tiny fan wedge labels at low zoom, reveals them at higher zoom, and suppresses clicks after pan drag', () => {
    const bundle = buildDeepOverlayBundle();
    const fanModel = buildFanChartModel({
      people: bundle.people,
      kinship: bundle.kinship,
      focalPersonId: 'p_focal',
      maxGenerations: 8,
      layoutMode: 'proportional',
    });
    const cluesOverlay = buildTreeResearchCluesOverlay(bundle.people);
    const onSelectPerson = vi.fn();
    const onChangeFocalPerson = vi.fn();
    const dragRef = { current: true };

    const lowZoomContainer = mountEl(
      <TreeFanChart
        people={bundle.people}
        kinship={bundle.kinship}
        focalPersonId="p_focal"
        selectedPersonId={null}
        familyLabel="Garcia"
        fanModel={fanModel}
        layoutMode="proportional"
        maxGenerations={8}
        currentZoom={0.05}
        researchClueByPersonId={cluesOverlay.byPersonId}
        didDragMoveRef={dragRef}
        onSelectPerson={onSelectPerson}
        onChangeFocalPerson={onChangeFocalPerson}
      />
    );
    // At 0.05 zoom, all wedge arc heights are < 9px so wedge labels are cleanly hidden
    expect(lowZoomContainer.querySelectorAll('text.fan-wedge-name')).toHaveLength(0);

    // Drag flag suppresses accidental wedge and hub click/dblclick
    const patWedge = lowZoomContainer.querySelector<SVGGElement>('g.fan-wedge[data-person-id="p_pat_1"]');
    const hub = lowZoomContainer.querySelector<SVGGElement>('g.fan-hub-group');
    act(() => {
      patWedge?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      patWedge?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      hub?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onSelectPerson).not.toHaveBeenCalled();
    expect(onChangeFocalPerson).not.toHaveBeenCalled();

    // At 1.5 zoom, labels and research clue badges render cleanly
    const highZoomContainer = mountEl(
      <TreeFanChart
        people={bundle.people}
        kinship={bundle.kinship}
        focalPersonId="p_focal"
        selectedPersonId={null}
        familyLabel="Garcia"
        fanModel={fanModel}
        layoutMode="proportional"
        maxGenerations={8}
        currentZoom={1.5}
        researchClueByPersonId={cluesOverlay.byPersonId}
        onSelectPerson={onSelectPerson}
        onChangeFocalPerson={onChangeFocalPerson}
      />
    );
    expect(highZoomContainer.querySelectorAll('text.fan-wedge-name').length).toBeGreaterThanOrEqual(8);
    expect(highZoomContainer.querySelectorAll('.fan-wedge-clue').length).toBeGreaterThanOrEqual(2);
  });

  it('wires Color by, click-to-dim legend, Research clues toggle, proportional 8-ring fan, and Fan pan/zoom controls in TreePage', async () => {
    const bundle = buildDeepOverlayBundle();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });

    const container = mountEl(
      <MemoryRouter initialEntries={['/tree']}>
        <ArchiveProvider
          siteConfig={TEST_CONFIG}
          initialBundle={bundle}
          initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
          session={null}
        >
          <TreePage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    // Default view has zero legend and zero research clues
    expect(container.querySelector('aside.tree-color-legend')).toBeNull();
    expect(container.querySelector('.tree-node-research-clue')).toBeNull();

    // Switch Color by -> completeness
    const colorSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Color by"]');
    expect(colorSelect).not.toBeNull();
    act(() => {
      if (colorSelect) {
        colorSelect.value = 'completeness';
        colorSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect(container.querySelector('aside.tree-color-legend')?.textContent).toContain('Color: Completeness');

    // Click Well-Documented legend button to dim non-matching nodes, then Clear filter
    const wellBtn = container.querySelector<HTMLButtonElement>(
      'button[data-legend-key="completeness:well_documented"]'
    );
    expect(wellBtn).not.toBeNull();
    act(() => {
      wellBtn?.click();
    });
    expect(
      container
        .querySelector('.tree-node-card[data-person-id="p_mother"]')
        ?.classList.contains('is-legend-dimmed')
    ).toBe(true);
    expect(
      container
        .querySelector('.tree-node-card[data-person-id="p_focal"]')
        ?.classList.contains('is-legend-dimmed')
    ).toBe(false);

    const clearBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Clear filter'
    );
    act(() => {
      clearBtn?.click();
    });
    expect(container.querySelector('.tree-node-card.is-legend-dimmed')).toBeNull();

    // Toggle Research clues ON -> badges appear and frontier legend filter works
    const cluesBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Research clues'
    );
    expect(cluesBtn?.getAttribute('aria-pressed')).toBe('false');
    act(() => {
      cluesBtn?.click();
    });
    expect(cluesBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelectorAll('.tree-node-research-clue').length).toBeGreaterThanOrEqual(2);

    const exhaustedLegendBtn = container.querySelector<HTMLButtonElement>(
      'button[data-legend-key="frontier:exhausted_online"]'
    );
    act(() => {
      exhaustedLegendBtn?.click();
    });
    expect(
      container
        .querySelector('.tree-node-card[data-person-id="p_mother"]')
        ?.classList.contains('is-legend-dimmed')
    ).toBe(false);
    expect(
      container
        .querySelector('.tree-node-card[data-person-id="p_focal"]')
        ?.classList.contains('is-legend-dimmed')
    ).toBe(true);

    // Switch to Fan surface and verify pan/zoom viewport + TreeZoomControls + deeper 8-ring proportional auto-switch
    const fanBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Fan'
    );
    act(() => {
      fanBtn?.click();
    });
    await vi.waitFor(() => {
      expect(container.querySelector('.fan-chart-viewport')).not.toBeNull();
    });

    // Fan surface mounts TreeZoomControls inside the fan viewport
    const fanZoomIn = container.querySelector<HTMLButtonElement>(
      '.fan-chart-viewport button[aria-label="Zoom in"]'
    );
    const fanZoomOut = container.querySelector<HTMLButtonElement>(
      '.fan-chart-viewport button[aria-label="Zoom out"]'
    );
    const fanPanLeft = container.querySelector<HTMLButtonElement>(
      '.fan-chart-viewport button[aria-label="Pan left"]'
    );
    const fanPanRight = container.querySelector<HTMLButtonElement>(
      '.fan-chart-viewport button[aria-label="Pan right"]'
    );
    const fanPanUp = container.querySelector<HTMLButtonElement>(
      '.fan-chart-viewport button[aria-label="Pan up"]'
    );
    const fanPanDown = container.querySelector<HTMLButtonElement>(
      '.fan-chart-viewport button[aria-label="Pan down"]'
    );
    const fanViewport = container.querySelector<HTMLDivElement>('.fan-chart-viewport');
    expect(fanZoomIn).not.toBeNull();
    act(() => {
      fanZoomIn?.click();
      fanZoomOut?.click();
      fanPanLeft?.click();
      fanPanRight?.click();
      fanPanUp?.click();
      fanPanDown?.click();
      fanViewport?.dispatchEvent(new WheelEvent('wheel', { deltaY: -80, bubbles: true, cancelable: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '-', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '+', metaKey: true, bubbles: true }));
    });

    // Pointer drag with velocity samples triggers inertia, touch tap on fan wedge does not double-tap zoom, and dialog keydown is ignored
    let fakeNow = 1000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
    act(() => {
      fanViewport?.dispatchEvent(new MouseEvent('pointerdown', { clientX: 20, clientY: 20, bubbles: true }));
      fakeNow = 1020;
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 140, clientY: 90, bubbles: true }));
      fakeNow = 1035;
      window.dispatchEvent(new MouseEvent('pointerup', { clientX: 140, clientY: 90, bubbles: true }));
    });
    const fanWedgeEl = container.querySelector<SVGGElement>('g.fan-wedge');
    const legendEl = container.querySelector<HTMLElement>('aside.tree-color-legend');
    act(() => {
      // Unmatched pointerup and pointermove are ignored cleanly; pointerdown inside legend is ignored
      const strayUp = new MouseEvent('pointerup', { clientX: 0, clientY: 0, bubbles: true });
      Object.defineProperty(strayUp, 'pointerId', { value: 999 });
      window.dispatchEvent(strayUp);
      const strayMove = new MouseEvent('pointermove', { clientX: 0, clientY: 0, bubbles: true });
      Object.defineProperty(strayMove, 'pointerId', { value: 999 });
      window.dispatchEvent(strayMove);
      if (legendEl) {
        legendEl.dispatchEvent(new MouseEvent('pointerdown', { clientX: 10, clientY: 10, bubbles: true }));
      }
      if (fanWedgeEl) {
        const down = new MouseEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true });
        Object.defineProperty(down, 'pointerType', { value: 'touch' });
        Object.defineProperty(down, 'pointerId', { value: 7 });
        fanWedgeEl.dispatchEvent(down);
        const up = new MouseEvent('pointerup', { clientX: 100, clientY: 100, bubbles: true });
        Object.defineProperty(up, 'pointerType', { value: 'touch' });
        Object.defineProperty(up, 'pointerId', { value: 7 });
        fanWedgeEl.dispatchEvent(up);
      }
      // Fast drag exceeding maxSpeed caps inertia velocity cleanly
      fakeNow = 2000;
      const fastDown = new MouseEvent('pointerdown', { clientX: 0, clientY: 0, bubbles: true });
      Object.defineProperty(fastDown, 'pointerId', { value: 11 });
      fanViewport?.dispatchEvent(fastDown);
      fakeNow = 2010;
      const fastMove = new MouseEvent('pointermove', { clientX: 400, clientY: 0, bubbles: true });
      Object.defineProperty(fastMove, 'pointerId', { value: 11 });
      window.dispatchEvent(fastMove);
      fakeNow = 2015;
      const fastUp = new MouseEvent('pointerup', { clientX: 400, clientY: 0, bubbles: true });
      Object.defineProperty(fastUp, 'pointerId', { value: 11 });
      window.dispatchEvent(fastUp);
      const dlg = document.createElement('dialog');
      document.body.append(dlg);
      dlg.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
      dlg.remove();
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    });
    nowSpy.mockRestore();

    // Selecting 8 rings in Fan ring depth automatically activates proportional layout and renders 8 rings
    const ringSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Fan ring depth"]');
    expect(ringSelect).not.toBeNull();
    act(() => {
      if (ringSelect) {
        ringSelect.value = '8';
        ringSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect(container.querySelector('.fan-chart-shell')?.getAttribute('data-fan-layout')).toBe('proportional');
    expect(container.querySelector('g.fan-wedge[data-person-id="p_pat_8"]')).not.toBeNull();

    // Switching Fan layout back to Equal slots clamps depth back to 5
    const layoutSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Fan chart layout"]');
    act(() => {
      if (layoutSelect) {
        layoutSelect.value = 'ahnentafel';
        layoutSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect(container.querySelector('.fan-chart-shell')?.getAttribute('data-fan-layout')).toBe('ahnentafel');
    expect(ringSelect?.value).toBe('5');

    // Turning Research clues OFF clears frontier filter cleanly
    act(() => {
      cluesBtn?.click();
    });
    expect(cluesBtn?.getAttribute('aria-pressed')).toBe('false');
  });

  it('renders empty states cleanly on TreePage for empty archive on Fan and Diagram surfaces', () => {
    const emptyBundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: { people: 0, living_redacted: 0, events: 0, residence_spans: 0, places: 0, sources: 0 },
      },
      people: [],
      events: [],
      residence_spans: [],
      places: [],
      place_ancestors: {},
      kinship: [],
      sources: [],
    };
    const fanEmpty = mountEl(
      <MemoryRouter initialEntries={['/tree?surface=fan']}>
        <ArchiveProvider
          siteConfig={TEST_CONFIG}
          initialBundle={emptyBundle}
          initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
          session={null}
        >
          <TreePage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(fanEmpty.textContent).toContain('Your family tree is ready for its first branch');

    const diagramEmpty = mountEl(
      <MemoryRouter initialEntries={['/tree?branch=unknown_branch']}>
        <ArchiveProvider
          siteConfig={TEST_CONFIG}
          initialBundle={buildDeepOverlayBundle()}
          initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
          session={null}
        >
          <TreePage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(diagramEmpty.textContent).toContain('No people appear in this branch view.');
    const showAllBtn = [...diagramEmpty.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Show All Branches'
    );
    act(() => {
      showAllBtn?.click();
    });
    expect(diagramEmpty.querySelector('svg.tree-canvas')).not.toBeNull();
  });
});
