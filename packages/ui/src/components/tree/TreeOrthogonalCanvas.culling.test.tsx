/** @vitest-environment jsdom */
import type { ArchiveBundle, KinloomSiteConfig, KinshipEdge, Person, Place } from '@kinloom/core';
import { parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import * as archivalTreeModel from '../../lib/archivalTreeModel.js';
import {
  ARCHIVAL_EARLY_CHIP_H,
  ARCHIVAL_EARLY_CHIP_W,
  ARCHIVAL_NODE_H,
  ARCHIVAL_NODE_W,
  type ArchivalDiagramLayout,
  buildArchivalTreeModel,
  computeArchivalDiagramLayout,
  type DiagramEarlyLossStrip,
  type DiagramHangingGridRail,
  type DiagramOrthogonalBus,
  type LineageSpotlight,
  type SemanticZoomLevel,
} from '../../lib/archivalTreeModel.js';
import { TreePage } from '../../pages/TreePage.js';
import { HangingRailItem, OrthogonalBusItem } from './TreeEdgesLayer.js';
import * as TreeNodeCardContentModule from './TreeNodeCardContent.js';
import { TreeOrthogonalCanvas, type TreeViewportSnapshot } from './TreeOrthogonalCanvas.js';
import * as treeEdgesHelpers from './treeEdgesHelpers.js';
import {
  buildLayoutSpatialIndex,
  computeQuantizedCullRect,
  rectsIntersect,
  shouldUpdateCullRect,
} from './treeViewportCulling.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const EMPTY_THUMB_MAP: ReadonlyMap<string, string> = new Map();

function makeSyntheticPerson(overrides: Partial<Person> & Pick<Person, 'id' | 'slug' | 'full_name'>): Person {
  const parts = overrides.full_name.split(' ');
  return {
    given_name: parts[0] ?? overrides.full_name,
    surname: parts.at(-1) ?? '',
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'collateral',
    branch: 'alder',
    birth_edtf: '1850',
    death_edtf: '1920',
    birth_year: 1850,
    death_year: 1920,
    portrait_url: null,
    event_count: 1,
    primary_place_id: 'plc_town_1',
    ...overrides,
  };
}

function buildMultiBranchTestBundle(options?: {
  readonly generations?: number;
  readonly perGeneration?: number;
}): { readonly bundle: ArchiveBundle; readonly siteConfig: KinloomSiteConfig } {
  const generations = options?.generations ?? 4;
  const perGeneration = options?.perGeneration ?? 12;
  const places: Place[] = [
    {
      id: 'plc_town_1',
      slug: 'alder-haven',
      name: 'Alder Haven',
      full_name: 'Alder Haven, Maine, USA',
      place_type: 'town',
      parent_id: null,
      lat: 43.65,
      lng: -70.25,
    },
  ];
  const people: Person[] = [];
  const kinship: KinshipEdge[] = [];
  const genBuckets: Person[][] = Array.from({ length: generations }, () => []);

  let counter = 0;
  for (let gen = 0; gen < generations; gen += 1) {
    const baseYear = 1740 + gen * 25;
    for (let idx = 0; idx < perGeneration; idx += 1) {
      counter += 1;
      const id = `p_syn_${String(counter).padStart(4, '0')}`;
      const isPivot = gen === generations - 2 && idx === 0;
      const person = makeSyntheticPerson({
        id,
        slug: `alder-person-${counter}`,
        full_name: `Alder Person ${counter}`,
        given_name: `Person${counter}`,
        surname: 'Alder',
        sex: idx % 2 === 0 ? 'M' : 'F',
        lineage_group: isPivot ? 'pivot_ancestor' : idx < 4 ? 'direct_ancestor' : 'collateral',
        birth_year: baseYear + (idx % 6),
        death_year: baseYear + 65 + (idx % 12),
        birth_edtf: String(baseYear + (idx % 6)),
        death_edtf: String(baseYear + 65 + (idx % 12)),
      });
      people.push(person);
      genBuckets[gen]?.push(person);
    }
  }

  const pairCount = Math.floor((perGeneration * 2) / 5);
  for (let gen = 0; gen < generations; gen += 1) {
    const members = genBuckets[gen] ?? [];
    for (let pair = 0; pair < pairCount; pair += 1) {
      const a = members[pair * 2];
      const b = members[pair * 2 + 1];
      if (a && b) {
        kinship.push({ from: a.id, to: b.id, relation: 'spouse' });
        kinship.push({ from: b.id, to: a.id, relation: 'spouse' });
      }
    }
    if (gen > 0) {
      const prevMembers = genBuckets[gen - 1] ?? [];
      for (let idx = 0; idx < members.length; idx += 1) {
        const child = members[idx];
        const coupleIdx = idx % Math.max(1, pairCount);
        const father = prevMembers[coupleIdx * 2];
        const mother = prevMembers[coupleIdx * 2 + 1];
        if (child && father) {
          kinship.push({ from: father.id, to: child.id, relation: 'parent' });
        }
        if (child && mother) {
          kinship.push({ from: mother.id, to: child.id, relation: 'parent' });
        }
      }
    }
  }

  // Add early-loss children on two separate couples so multiple CanvasEarlyLossStrip instances exist
  const earlyParents = [genBuckets[0]?.[0], genBuckets[0]?.[1], genBuckets[0]?.[2], genBuckets[0]?.[3]];
  for (let i = 0; i < 4; i += 1) {
    const p1 = earlyParents[i < 2 ? 0 : 2];
    const p2 = earlyParents[i < 2 ? 1 : 3];
    if (p1 && p2) {
      const infant = makeSyntheticPerson({
        id: `p_early_${i + 1}`,
        slug: `early-child-${i + 1}`,
        full_name: `Infant ${i + 1} Alder`,
        given_name: `Infant${i + 1}`,
        surname: 'Alder',
        birth_year: 1765 + i,
        death_year: 1766 + i,
        birth_edtf: String(1765 + i),
        death_edtf: String(1766 + i),
      });
      people.push(infant);
      kinship.push({ from: p1.id, to: infant.id, relation: 'parent' });
      kinship.push({ from: p2.id, to: infant.id, relation: 'parent' });
    }
  }

  const siteConfig = parseKinloomConfig({
    site: {
      title: 'Alder Synthetic Archive',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_CULL_TEST',
    },
    branches: [
      {
        id: 'alder',
        label: 'Alder Line',
        surnames: ['Alder'],
        lineageGroups: ['pivot_ancestor', 'direct_ancestor', 'collateral'],
        supportsDirectMode: true,
      },
    ],
  });

  const bundle: ArchiveBundle = {
    meta: {
      build_mode: 'public',
      generated_at: '2026-01-01T00:00:00Z',
      counts: {
        people: people.length,
        living_redacted: 0,
        events: 0,
        residence_spans: 0,
        places: places.length,
        sources: 0,
        media: 0,
        narratives: 0,
      },
    },
    people,
    events: [],
    residence_spans: [],
    places,
    place_ancestors: {},
    sources: [],
    kinship,
    media: [],
    narratives: [],
  };

  return { bundle, siteConfig };
}

function createViewportController(initial: TreeViewportSnapshot) {
  let current = initial;
  const listeners = new Set<(snapshot: TreeViewportSnapshot) => void>();
  return {
    getViewportSnapshot: (): TreeViewportSnapshot => current,
    subscribeTransform: (listener: (snapshot: TreeViewportSnapshot) => void): (() => void) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
    emit: (next: TreeViewportSnapshot): void => {
      current = next;
      for (const listener of listeners) {
        listener(next);
      }
    },
  };
}

describe('treeViewportCulling & TreeOrthogonalCanvas optimization suite', () => {
  const roots: Array<{ unmount: () => void; container: HTMLDivElement }> = [];

  afterEach(() => {
    vi.restoreAllMocks();
    while (roots.length > 0) {
      const entry = roots.pop();
      if (entry) {
        act(() => {
          entry.unmount();
        });
        entry.container.remove();
      }
    }
    document.documentElement.classList.remove('tree-viewport-lock');
  });

  it('quantizes overscan rectangles and suppresses updates for sub-threshold pans while shrinking on zoom-in', () => {
    const initial: TreeViewportSnapshot = {
      pan: { x: -1000, y: -500 },
      zoom: 1,
      viewportWidth: 1000,
      viewportHeight: 600,
    };
    const cullRect = computeQuantizedCullRect(initial);

    // Small pan inside the overscan buffer does not trigger a cull rect update
    expect(
      shouldUpdateCullRect(cullRect, {
        ...initial,
        pan: { x: -1060, y: -530 },
      })
    ).toBe(false);

    // Panning near/past the buffer edge triggers an update
    expect(
      shouldUpdateCullRect(cullRect, {
        ...initial,
        pan: { x: -1550, y: -500 },
      })
    ).toBe(true);

    // Zooming in sharply from overview to detail triggers shrinking the oversized buffer
    const overviewCull = computeQuantizedCullRect({
      pan: { x: 0, y: 0 },
      zoom: 0.2,
      viewportWidth: 1200,
      viewportHeight: 760,
    });
    expect(
      shouldUpdateCullRect(overviewCull, {
        pan: { x: -1000, y: -500 },
        zoom: 1,
        viewportWidth: 1200,
        viewportHeight: 760,
      })
    ).toBe(true);
  });

  it('preserves long horizontal bus rails spanning across the viewport when both endpoints are offscreen', () => {
    const longBus: DiagramOrthogonalBus = {
      unionId: 'u_wide',
      parentIds: ['p1', 'p2'],
      childIds: ['c1', 'c2'],
      isDirect: true,
      hubX: 100,
      hubY: 120,
      busY: 220,
      railMinX: 100,
      railMaxX: 6000,
      stemPoints: [
        { x: 100, y: 120 },
        { x: 100, y: 220 },
      ],
      childDrops: [
        {
          childId: 'c1',
          x: 100,
          toY: 280,
          isDirect: true,
          points: [
            { x: 100, y: 220 },
            { x: 100, y: 280 },
          ],
        },
        {
          childId: 'c2',
          x: 6000,
          toY: 280,
          isDirect: false,
          points: [
            { x: 6000, y: 220 },
            { x: 6000, y: 280 },
          ],
        },
      ],
    };
    const layout: ArchivalDiagramLayout = {
      nodes: [],
      byId: new Map(),
      hubs: [],
      buses: [longBus],
      hangingRails: [],
      siblingToggles: [],
      earlyLossStrips: [],
      genBands: [],
      bounds: { minX: 0, minY: 0, maxX: 6200, maxY: 600 },
    };
    const spatial = buildLayoutSpatialIndex(layout);
    const middleViewport = { minX: 2400, minY: 100, maxX: 3400, maxY: 500 };
    const busBounds = spatial.busBounds[0];
    expect(busBounds).toBeDefined();
    expect(busBounds ? rectsIntersect(busBounds, middleViewport) : false).toBe(true);
  });

  it('renders 28 early-loss chips with exactly 1 root <defs> and deduplicated chip <clipPath> by dimensions', () => {
    const chips = Array.from({ length: 28 }, (_, idx) => {
      const person = makeSyntheticPerson({
        id: `p_chip_${idx + 1}`,
        slug: `chip-${idx + 1}`,
        full_name: `Chip ${idx + 1} Alder`,
        given_name: `Chip${idx + 1}`,
        birth_year: 1850,
        death_year: 1851,
        birth_edtf: '1850',
        death_edtf: '1851',
      });
      return {
        person,
        unionId: 'u_early_28',
        x: 20 + (idx % 7) * (ARCHIVAL_EARLY_CHIP_W + 10),
        y: 40 + Math.floor(idx / 7) * (ARCHIVAL_EARLY_CHIP_H + 8),
        // 26 chips at default size, 2 chips at a distinct width to verify deduplication by (width, height)
        width: idx < 26 ? ARCHIVAL_EARLY_CHIP_W : ARCHIVAL_EARLY_CHIP_W + 24,
        height: ARCHIVAL_EARLY_CHIP_H,
      };
    });
    const strip: DiagramEarlyLossStrip = {
      unionId: 'u_early_28',
      parentIds: ['p_parent_1'],
      x: 10,
      y: 20,
      width: 900,
      height: 220,
      stemFromX: 120,
      stemFromY: 0,
      chips,
    };
    const layout: ArchivalDiagramLayout = {
      nodes: [],
      byId: new Map(),
      hubs: [],
      buses: [],
      hangingRails: [],
      siblingToggles: [],
      earlyLossStrips: [strip],
      genBands: [],
      bounds: { minX: 0, minY: 0, maxX: 1000, maxY: 300 },
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push({ unmount: () => root.unmount(), container });

    act(() => {
      root.render(
        <TreeOrthogonalCanvas
          layout={layout}
          spotlight={null}
          selectedPersonId={null}
          semanticZoom="detail"
          activeBranchLabel="Alder"
          personThumbMap={EMPTY_THUMB_MAP}
          baseUrl="/"
          onSelectPerson={vi.fn()}
          onToggleUnionSiblings={vi.fn()}
        />
      );
    });

    const svg = container.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg?.querySelectorAll('.tree-diagram-early-chip').length).toBe(28);
    expect(svg?.querySelectorAll('defs').length).toBe(1);
    const earlyClipPaths = svg?.querySelectorAll('defs clipPath[id^="tree-early-chip-clip-"]');
    expect(earlyClipPaths?.length).toBe(2);
  });

  it('re-renders only affected cards, buses, hanging rails, and early-loss strips when clicking a person', () => {
    const { bundle, siteConfig } = buildMultiBranchTestBundle({ generations: 3, perGeneration: 10 });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push({ unmount: () => root.unmount(), container });

    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true, writable: true });
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true, writable: true });

    const nodeCardVisualsSpy = vi.spyOn(TreeNodeCardContentModule, 'resolveNodeCardVisuals');
    const busStemSpy = vi.spyOn(treeEdgesHelpers, 'resolveStemPath');
    const earlyLossAgeSpy = vi.spyOn(archivalTreeModel, 'formatEarlyLossAgeLabel');

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/tree?surface=diagram&mode=full']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            baseUrl="/"
            initialBundle={bundle}
            initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
            session={null}
          >
            <TreePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    const totalCards = container.querySelectorAll('.tree-layer-nodes .tree-node-card').length;
    const totalBuses = container.querySelectorAll('.tree-layer-buses .tree-bus-group').length;
    const totalEarlyStrips = container.querySelectorAll('.tree-diagram-early-strip').length;
    expect(totalCards).toBeGreaterThanOrEqual(15);
    expect(totalBuses).toBeGreaterThanOrEqual(4);
    expect(totalEarlyStrips).toBeGreaterThanOrEqual(2);

    nodeCardVisualsSpy.mockClear();
    busStemSpy.mockClear();
    earlyLossAgeSpy.mockClear();

    // Select a leaf person who is NOT connected to every card, bus, or early-loss strip
    const targetCard = container.querySelector<SVGGElement>(
      '.tree-layer-nodes .tree-node-card[data-person-id="p_syn_0028"]'
    );
    expect(targetCard).not.toBeNull();
    act(() => {
      targetCard?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const renderedCardIds = new Set(
      nodeCardVisualsSpy.mock.calls.length > 0
        ? container.querySelectorAll('.tree-layer-nodes .tree-node-card.is-lit')
        : []
    );
    const renderedBusIds = new Set(busStemSpy.mock.calls.map(([bus]) => bus.unionId));

    // Only the newly selected and lineage-lit cards, buses, and early-loss strips should re-render
    expect(renderedCardIds.size).toBeGreaterThan(0);
    expect(nodeCardVisualsSpy.mock.calls.length).toBeGreaterThan(0);
    expect(nodeCardVisualsSpy.mock.calls.length).toBeLessThan(totalCards);
    expect(renderedBusIds.size).toBeGreaterThan(0);
    expect(renderedBusIds.size).toBeLessThan(totalBuses);
    // Unrelated early-loss strips must not re-render
    expect(earlyLossAgeSpy.mock.calls.length).toBeLessThan(4);
  });

  it('skips re-rendering unaffected OrthogonalBusItem and HangingRailItem across null <-> non-null selection transitions', () => {
    const bus: DiagramOrthogonalBus = {
      unionId: 'u_1',
      parentIds: ['p_a', 'p_b'],
      childIds: ['p_c'],
      isDirect: false,
      hubX: 100,
      hubY: 50,
      busY: 100,
      railMinX: 80,
      railMaxX: 120,
      stemPoints: [
        { x: 100, y: 50 },
        { x: 100, y: 100 },
      ],
      childDrops: [
        {
          childId: 'p_c',
          x: 100,
          toY: 140,
          isDirect: false,
          points: [
            { x: 100, y: 100 },
            { x: 100, y: 140 },
          ],
        },
      ],
    };
    const rail: DiagramHangingGridRail = {
      unionId: 'u_rail_1',
      parentIds: ['p_a'],
      childIds: ['p_r1', 'p_r2'],
      spineX: 200,
      topY: 100,
      bottomY: 220,
      ticks: [
        { childId: 'p_r1', y: 140, side: 'right', toX: 220 },
        { childId: 'p_r2', y: 200, side: 'right', toX: 220 },
      ],
    };

    const busStemSpy = vi.spyOn(treeEdgesHelpers, 'resolveStemPath');
    const railChildIdsRead = vi.fn();
    const trackedRail: DiagramHangingGridRail = {
      ...rail,
      get childIds() {
        railChildIdsRead();
        return rail.childIds;
      },
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push({ unmount: () => root.unmount(), container });

    const renderWith = (highlightedIds: ReadonlySet<string> | null, isUnionLit: boolean): void => {
      act(() => {
        root.render(
          <svg>
            <title>Test edges</title>
            <OrthogonalBusItem bus={bus} highlightedIds={highlightedIds} isUnionLit={isUnionLit} />
            <HangingRailItem rail={trackedRail} highlightedIds={highlightedIds} />
          </svg>
        );
      });
    };

    // Initial mount
    renderWith(null, false);
    expect(busStemSpy).toHaveBeenCalledTimes(1);

    // Transition null -> unrelated highlightedIds: neither memoized item should re-render
    busStemSpy.mockClear();
    const railGroupBefore = container.querySelector('.tree-hanging-rail');
    railChildIdsRead.mockClear();
    renderWith(new Set(['p_unrelated']), false);
    expect(busStemSpy).toHaveBeenCalledTimes(0);
    // Comparator reads childIds once, component body does NOT re-execute
    expect(railChildIdsRead).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.tree-hanging-rail')).toBe(railGroupBefore);

    // Transition unrelated highlightedIds -> null: still no re-render (prev.highlightedIds remained null after bailout)
    railChildIdsRead.mockClear();
    renderWith(null, false);
    expect(busStemSpy).toHaveBeenCalledTimes(0);
    expect(railChildIdsRead).toHaveBeenCalledTimes(0);

    // Lighting a child in the rail and bus triggers exact re-renders
    railChildIdsRead.mockClear();
    renderWith(new Set(['p_a', 'p_c', 'p_r1']), true);
    expect(busStemSpy).toHaveBeenCalledTimes(1);
    // Comparator reads childIds once AND component body reads childIds once on re-render
    expect(railChildIdsRead).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.tree-hanging-rail')?.classList.contains('is-lit')).toBe(true);
  });

  it('pins selected, anchor, and keyboard-focused elements across pan boundaries and restores focus on Escape', () => {
    const { bundle } = buildMultiBranchTestBundle({ generations: 5, perGeneration: 20 });
    const model = buildArchivalTreeModel({
      people: bundle.people,
      kinship: bundle.kinship,
      branchFilter: null,
      mode: 'full',
      expandedUnionIds: new Set(),
    });
    const layout = computeArchivalDiagramLayout(model);
    const targetNode = layout.nodes[0];
    const anchorNode = layout.nodes[1];
    expect(targetNode).toBeDefined();
    expect(anchorNode).toBeDefined();
    if (!targetNode || !anchorNode) return;

    const controller = createViewportController({
      pan: { x: -targetNode.x + 100, y: -targetNode.y + 100 },
      zoom: 1,
      viewportWidth: 800,
      viewportHeight: 600,
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push({ unmount: () => root.unmount(), container });

    const renderCanvas = (selectedPersonId: string | null, spotlight: LineageSpotlight | null): void => {
      act(() => {
        root.render(
          <TreeOrthogonalCanvas
            layout={layout}
            spotlight={spotlight}
            selectedPersonId={selectedPersonId}
            anchorPersonId={anchorNode.person.id}
            semanticZoom="detail"
            activeBranchLabel="Alder"
            personThumbMap={EMPTY_THUMB_MAP}
            baseUrl="/"
            onSelectPerson={vi.fn()}
            onToggleUnionSiblings={vi.fn()}
            getViewportSnapshot={controller.getViewportSnapshot}
            subscribeTransform={controller.subscribeTransform}
          />
        );
      });
    };

    renderCanvas(targetNode.person.id, null);

    const targetCard = container.querySelector<SVGGElement>(
      `.tree-node-card[data-person-id="${targetNode.person.id}"]`
    );
    expect(targetCard).not.toBeNull();
    act(() => {
      targetCard?.focus();
    });
    expect(document.activeElement).toBe(targetCard);

    // Pan viewport far away so both targetNode and anchorNode are completely outside the cull buffer
    act(() => {
      controller.emit({
        pan: { x: -layout.bounds.maxX - 5000, y: -layout.bounds.maxY - 5000 },
        zoom: 1,
        viewportWidth: 800,
        viewportHeight: 600,
      });
    });

    // Both selected person and anchor person remain mounted in the SVG DOM
    const pinnedSelected = container.querySelector<SVGGElement>(
      `.tree-node-card[data-person-id="${targetNode.person.id}"]`
    );
    const pinnedAnchor = container.querySelector<SVGGElement>(
      `.tree-node-card[data-person-id="${anchorNode.person.id}"]`
    );
    expect(pinnedSelected).not.toBeNull();
    expect(pinnedAnchor).not.toBeNull();

    // Simulate Escape clearing selection while restoring focus to the pinned node
    act(() => {
      pinnedSelected?.focus();
    });
    renderCanvas(null, null);

    // Focused element remains mounted and keeps focus even after selectedPersonId is null
    const stillFocused = container.querySelector<SVGGElement>(
      `.tree-node-card[data-person-id="${targetNode.person.id}"]`
    );
    expect(stillFocused).not.toBeNull();
    expect(document.activeElement).toBe(stillFocused);
  });

  it('substantially reduces mounted SVG elements on a 600-person archive at detail, compact, and overview zoom while keeping culling optional', () => {
    const { bundle } = buildMultiBranchTestBundle({ generations: 10, perGeneration: 60 });
    const model = buildArchivalTreeModel({
      people: bundle.people,
      kinship: bundle.kinship,
      branchFilter: null,
      mode: 'full',
      expandedUnionIds: new Set(),
    });
    const layout = computeArchivalDiagramLayout(model);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push({ unmount: () => root.unmount(), container });

    // 1. Without viewport subscription props: full layout renders unculled
    act(() => {
      root.render(
        <TreeOrthogonalCanvas
          layout={layout}
          spotlight={null}
          selectedPersonId={null}
          semanticZoom="detail"
          activeBranchLabel="Alder"
          personThumbMap={EMPTY_THUMB_MAP}
          baseUrl="/"
          onSelectPerson={vi.fn()}
          onToggleUnionSiblings={vi.fn()}
        />
      );
    });
    const unculledElements = container.querySelectorAll('svg *').length;
    const unculledCards = container.querySelectorAll('.tree-layer-nodes .tree-node-card').length;
    expect(unculledCards).toBe(layout.nodes.length);

    // 2. With viewport culling active across detail, compact, and overview zoom tiers
    const focalNode = layout.nodes[Math.floor(layout.nodes.length / 2)];
    expect(focalNode).toBeDefined();
    const cx = (focalNode?.x ?? 0) + ARCHIVAL_NODE_W / 2;
    const cy = (focalNode?.y ?? 0) + ARCHIVAL_NODE_H / 2;

    const tiers: ReadonlyArray<{ readonly level: SemanticZoomLevel; readonly zoom: number }> = [
      { level: 'detail', zoom: 0.9 },
      { level: 'compact', zoom: 0.5 },
      { level: 'overview', zoom: 0.25 },
    ];

    for (const tier of tiers) {
      const controller = createViewportController({
        pan: { x: 600 - cx * tier.zoom, y: 380 - cy * tier.zoom },
        zoom: tier.zoom,
        viewportWidth: 1200,
        viewportHeight: 760,
      });

      act(() => {
        root.render(
          <TreeOrthogonalCanvas
            layout={layout}
            spotlight={null}
            selectedPersonId={null}
            semanticZoom={tier.level}
            activeBranchLabel="Alder"
            personThumbMap={EMPTY_THUMB_MAP}
            baseUrl="/"
            onSelectPerson={vi.fn()}
            onToggleUnionSiblings={vi.fn()}
            getViewportSnapshot={controller.getViewportSnapshot}
            subscribeTransform={controller.subscribeTransform}
          />
        );
      });

      const culledElements = container.querySelectorAll('svg *').length;
      const culledCards = container.querySelectorAll('.tree-layer-nodes .tree-node-card').length;
      expect(culledCards).toBeGreaterThan(0);
      expect(culledCards).toBeLessThan(unculledCards);
      expect(culledElements).toBeLessThan(unculledElements);
    }
  });

  it('maintains mobile zoom cull hysteresis without flickering at 390x844 across zoomed thresholds', () => {
    for (const zoom of [1.5, 2.0, 3.0]) {
      const mobileSnapshot: TreeViewportSnapshot = {
        pan: { x: -420, y: -260 },
        zoom,
        viewportWidth: 390,
        viewportHeight: 844,
      };
      const cullRect = computeQuantizedCullRect(mobileSnapshot);
      expect(shouldUpdateCullRect(cullRect, mobileSnapshot)).toBe(false);
      expect(
        shouldUpdateCullRect(cullRect, {
          ...mobileSnapshot,
          pan: { x: -435, y: -275 },
        })
      ).toBe(false);
    }
  });

  it('always re-renders OrthogonalBusItem when bus geometry changes', () => {
    const initialBus: DiagramOrthogonalBus = {
      unionId: 'u_geom',
      parentIds: ['p_a'],
      childIds: ['p_c'],
      isDirect: true,
      hubX: 100,
      hubY: 50,
      busY: 100,
      railMinX: 80,
      railMaxX: 140,
      stemPoints: [
        { x: 100, y: 50 },
        { x: 100, y: 100 },
      ],
      childDrops: [
        {
          childId: 'p_c',
          x: 120,
          toY: 160,
          isDirect: true,
          points: [
            { x: 120, y: 100 },
            { x: 120, y: 160 },
          ],
        },
      ],
    };
    const updatedBus: DiagramOrthogonalBus = {
      ...initialBus,
      busY: 130,
      railMaxX: 260,
      stemPoints: [
        { x: 100, y: 50 },
        { x: 100, y: 130 },
      ],
      childDrops: [
        {
          childId: 'p_c',
          x: 240,
          toY: 190,
          isDirect: true,
          points: [
            { x: 240, y: 130 },
            { x: 240, y: 190 },
          ],
        },
      ],
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push({ unmount: () => root.unmount(), container });

    act(() => {
      root.render(
        <svg>
          <title>Bus geometry test</title>
          <OrthogonalBusItem bus={initialBus} highlightedIds={null} isUnionLit={false} />
        </svg>
      );
    });
    expect(container.querySelector('.tree-bus-rail')?.getAttribute('d')).toBe('M 80 100 H 140');

    act(() => {
      root.render(
        <svg>
          <title>Bus geometry test</title>
          <OrthogonalBusItem bus={updatedBus} highlightedIds={null} isUnionLit={false} />
        </svg>
      );
    });
    expect(container.querySelector('.tree-bus-rail')?.getAttribute('d')).toBe('M 80 130 H 260');
    expect(container.querySelector('.tree-bus-drop')?.getAttribute('d')).toBe('M 240 130 V 190');
  });

  it('pins adjacent previous and next tree nodes around keyboard focus so Tab traversal crosses cull boundaries cleanly', () => {
    const { bundle } = buildMultiBranchTestBundle({ generations: 5, perGeneration: 20 });
    const model = buildArchivalTreeModel({
      people: bundle.people,
      kinship: bundle.kinship,
      branchFilter: null,
      mode: 'full',
      expandedUnionIds: new Set(),
    });
    const layout = computeArchivalDiagramLayout(model);
    expect(layout.nodes.length).toBeGreaterThan(10);

    const midIndex = Math.floor(layout.nodes.length / 2);
    const prevNode = layout.nodes[midIndex - 1];
    const focusNode = layout.nodes[midIndex];
    const nextNode = layout.nodes[midIndex + 1];
    expect(prevNode && focusNode && nextNode).toBeTruthy();
    if (!prevNode || !focusNode || !nextNode) return;

    const controller = createViewportController({
      pan: { x: -focusNode.x + 100, y: -focusNode.y + 100 },
      zoom: 1,
      viewportWidth: 600,
      viewportHeight: 400,
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push({ unmount: () => root.unmount(), container });

    act(() => {
      root.render(
        <TreeOrthogonalCanvas
          layout={layout}
          spotlight={null}
          selectedPersonId={null}
          semanticZoom="detail"
          activeBranchLabel="Alder"
          personThumbMap={EMPTY_THUMB_MAP}
          baseUrl="/"
          onSelectPerson={vi.fn()}
          onToggleUnionSiblings={vi.fn()}
          getViewportSnapshot={controller.getViewportSnapshot}
          subscribeTransform={controller.subscribeTransform}
        />
      );
    });

    const focusCard = container.querySelector<SVGGElement>(
      `.tree-node-card[data-person-id="${focusNode.person.id}"]`
    );
    expect(focusCard).not.toBeNull();
    act(() => {
      focusCard?.focus();
    });

    // Pan completely away so focusNode and its neighbors are far outside the cull rect
    act(() => {
      controller.emit({
        pan: { x: -layout.bounds.maxX - 9000, y: -layout.bounds.maxY - 9000 },
        zoom: 1,
        viewportWidth: 600,
        viewportHeight: 400,
      });
    });

    // Focused node AND both immediate Tab neighbors remain mounted in DOM
    expect(container.querySelector(`.tree-node-card[data-person-id="${prevNode.person.id}"]`)).not.toBeNull();
    expect(
      container.querySelector(`.tree-node-card[data-person-id="${focusNode.person.id}"]`)
    ).not.toBeNull();
    expect(container.querySelector(`.tree-node-card[data-person-id="${nextNode.person.id}"]`)).not.toBeNull();
  });
});
