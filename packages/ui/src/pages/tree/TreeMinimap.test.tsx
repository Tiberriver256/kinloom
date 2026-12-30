/** @vitest-environment jsdom */
import type { Person } from '@kinloom/core';
import { act, Profiler, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as accessibleNameMod from '../../lib/accessibleName.js';
import type { ArchivalDiagramLayout, DiagramPlacedNode } from '../../lib/archivalTreeModel.js';
import { computeMinimapViewportRect, TreeMinimap } from './TreeMinimap.js';
import type { ViewportSnapshot } from './useTreeViewportTransform.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let activeCleanup: (() => void) | null = null;

afterEach(() => {
  activeCleanup?.();
  activeCleanup = null;
});

function makePerson(id: string): Person {
  return {
    id,
    slug: id,
    full_name: `Person ${id}`,
    given_name: 'Person',
    surname: id,
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'ancestor',
    branch: 'hale_line',
    birth_edtf: '',
    death_edtf: '',
    birth_year: 1820,
    death_year: 1890,
    portrait_url: null,
    event_count: 1,
    primary_place_id: null,
  };
}

function makeLayout(
  nodeCount: number,
  bounds: ArchivalDiagramLayout['bounds'] = { minX: 0, minY: 0, maxX: 2000, maxY: 1200 }
): ArchivalDiagramLayout {
  const nodes: DiagramPlacedNode[] = [];
  const byId = new Map<string, DiagramPlacedNode>();
  for (let i = 0; i < nodeCount; i += 1) {
    const person = makePerson(`p_${i}`);
    const node: DiagramPlacedNode = {
      person,
      gen: Math.floor(i / 20),
      x: bounds.minX + (i % 20) * 90,
      y: bounds.minY + Math.floor(i / 20) * 140,
      width: 60,
      height: 40,
      isDirect: i % 3 === 0,
      placement: 'rank',
      unionId: null,
    };
    nodes.push(node);
    byId.set(person.id, node);
  }
  const genBands: ArchivalDiagramLayout['genBands'] = [
    { gen: 0, label: 'G1', yearRange: '1820–1890', y: bounds.minY, height: 140 },
    { gen: 1, label: 'G2', yearRange: '1850–1920', y: bounds.minY + 140, height: 140 },
  ];
  return {
    nodes,
    byId,
    hubs: [],
    buses: [],
    hangingRails: [],
    siblingToggles: [],
    earlyLossStrips: [],
    genBands,
    bounds,
  };
}

interface ParentRerenderHarnessProps {
  readonly layout: ArchivalDiagramLayout;
  readonly getViewportSnapshot: () => ViewportSnapshot;
  readonly subscribeTransform: (listener: (snapshot: ViewportSnapshot) => void) => () => void;
  readonly onNavigateToPoint: (graphX: number, graphY: number) => void;
  readonly onPanBy: (dx: number, dy: number) => void;
  readonly onFit: () => void;
}

function ParentRerenderHarness({
  layout,
  getViewportSnapshot,
  subscribeTransform,
  onNavigateToPoint,
  onPanBy,
  onFit,
}: ParentRerenderHarnessProps) {
  const [tick, setTick] = useState(0);
  return (
    <div data-tick={tick}>
      <button
        type="button"
        className="rerender-parent-btn"
        onClick={() => {
          setTick((n) => n + 1);
        }}
      >
        Rerender parent
      </button>
      <TreeMinimap
        layout={layout}
        spotlight={null}
        selectedPersonId={null}
        anchorPersonId={null}
        getViewportSnapshot={getViewportSnapshot}
        subscribeTransform={subscribeTransform}
        onNavigateToPoint={onNavigateToPoint}
        onPanBy={onPanBy}
        onFit={onFit}
      />
    </div>
  );
}

describe('computeMinimapViewportRect', () => {
  it('computes viewport indicator coordinates clamped to graph bounds and minimum dimensions', () => {
    const bounds = { minX: 0, minY: 0, maxX: 2000, maxY: 1000 };
    const normal = computeMinimapViewportRect(
      { pan: { x: -200, y: -100 }, zoom: 1, viewportWidth: 800, viewportHeight: 500 },
      bounds
    );
    expect(normal).toEqual({ x: 200, y: 100, width: 800, height: 500 });

    // Clamps to minimum indicator size when zoomed far in
    const zoomedIn = computeMinimapViewportRect(
      { pan: { x: -5000, y: -3000 }, zoom: 10, viewportWidth: 200, viewportHeight: 100 },
      bounds
    );
    expect(zoomedIn.width).toBe(80); // max(24, 2000 * 0.04)
    expect(zoomedIn.height).toBe(40); // max(20, 1000 * 0.04)
    expect(zoomedIn.x).toBe(500);
    expect(zoomedIn.y).toBe(300);

    // Clamps out-of-bounds pan inside graph bounds
    const offEdge = computeMinimapViewportRect(
      { pan: { x: -99999, y: -99999 }, zoom: 1, viewportWidth: 400, viewportHeight: 200 },
      bounds
    );
    expect(offEdge.x).toBe(bounds.maxX - 80);
    expect(offEdge.y).toBe(bounds.maxY - 40);
    expect(offEdge.width).toBe(80);
    expect(offEdge.height).toBe(40);
  });
});

describe('TreeMinimap ref-driven viewport updates and memoization', () => {
  it('updates viewport rect attributes via ref across transform frames without re-rendering or recreating node elements', () => {
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true, writable: true });

    const layout = makeLayout(120);
    let currentSnapshot: ViewportSnapshot = {
      pan: { x: -100, y: -50 },
      zoom: 1,
      viewportWidth: 800,
      viewportHeight: 500,
    };
    const listeners = new Set<(snapshot: ViewportSnapshot) => void>();
    const getViewportSnapshot = vi.fn(() => currentSnapshot);
    const subscribeTransform = vi.fn((listener: (snapshot: ViewportSnapshot) => void) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    });
    const onNavigateToPoint = vi.fn();
    const onPanBy = vi.fn();
    const onFit = vi.fn();

    let renderCount = 0;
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
      root.render(
        <Profiler
          id="tree-minimap"
          onRender={() => {
            renderCount += 1;
          }}
        >
          <TreeMinimap
            layout={layout}
            spotlight={null}
            selectedPersonId={null}
            anchorPersonId={null}
            getViewportSnapshot={getViewportSnapshot}
            subscribeTransform={subscribeTransform}
            onNavigateToPoint={onNavigateToPoint}
            onPanBy={onPanBy}
            onFit={onFit}
          />
        </Profiler>
      );
    });

    expect(renderCount).toBe(1);
    const toggleBtn = container.querySelector<HTMLButtonElement>('.tree-minimap-toggle');
    expect(toggleBtn).not.toBeNull();
    act(() => {
      toggleBtn?.click();
    });
    expect(listeners.size).toBe(1);
    const expandedRenderCount = renderCount;

    const viewportRect = container.querySelector<SVGRectElement>('.tree-minimap-viewport');
    expect(viewportRect).not.toBeNull();
    expect(viewportRect?.getAttribute('x')).toBe('100');
    expect(viewportRect?.getAttribute('y')).toBe('50');
    expect(viewportRect?.getAttribute('width')).toBe('800');
    expect(viewportRect?.getAttribute('height')).toBe('500');

    const nodeRectsBefore = [
      ...container.querySelectorAll('.tree-minimap-svg rect:not(.tree-minimap-viewport)'),
    ];
    expect(nodeRectsBefore).toHaveLength(120);

    // Emit 60 simulated pan/zoom/inertia frames
    act(() => {
      for (let frame = 1; frame <= 60; frame += 1) {
        currentSnapshot = {
          pan: { x: -100 - frame * 10, y: -50 - frame * 5 },
          zoom: 1,
          viewportWidth: 800,
          viewportHeight: 500,
        };
        for (const listener of listeners) {
          listener(currentSnapshot);
        }
      }
    });

    // Zero React re-renders during all 60 frames
    expect(renderCount).toBe(expandedRenderCount);
    expect(viewportRect?.getAttribute('x')).toBe('700');
    expect(viewportRect?.getAttribute('y')).toBe('350');
    expect(viewportRect?.getAttribute('width')).toBe('800');
    expect(viewportRect?.getAttribute('height')).toBe('500');

    // Static node <rect> DOM elements were preserved identically
    const nodeRectsAfter = [
      ...container.querySelectorAll('.tree-minimap-svg rect:not(.tree-minimap-viewport)'),
    ];
    expect(nodeRectsAfter).toHaveLength(120);
    expect(nodeRectsAfter[0]).toBe(nodeRectsBefore[0]);
    expect(nodeRectsAfter[119]).toBe(nodeRectsBefore[119]);

    // Keyboard navigation reads latest getViewportSnapshot() without state
    currentSnapshot = {
      pan: { x: -700, y: -350 },
      zoom: 1,
      viewportWidth: 1000,
      viewportHeight: 600,
    };
    const surface = container.querySelector<HTMLButtonElement>('.tree-minimap-surface');
    act(() => {
      surface?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      surface?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      surface?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    expect(onPanBy).toHaveBeenNthCalledWith(1, -160, 0);
    expect(onPanBy).toHaveBeenNthCalledWith(2, 0, -96);
    expect(onFit).toHaveBeenCalledTimes(1);
    expect(renderCount).toBe(expandedRenderCount);
  });

  it('skips subscribing while collapsed, seeds attributes on expand, and re-syncs when layout bounds change', () => {
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true, writable: true });

    const currentSnapshot: ViewportSnapshot = {
      pan: { x: -240, y: -120 },
      zoom: 1,
      viewportWidth: 600,
      viewportHeight: 400,
    };
    const listeners = new Set<(snapshot: ViewportSnapshot) => void>();
    const getViewportSnapshot = vi.fn(() => currentSnapshot);
    const subscribeTransform = vi.fn((listener: (snapshot: ViewportSnapshot) => void) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    });
    const onNavigateToPoint = vi.fn();
    const onPanBy = vi.fn();
    const onFit = vi.fn();

    const layoutA = makeLayout(10, { minX: 0, minY: 0, maxX: 2000, maxY: 1200 });
    const layoutB = makeLayout(10, { minX: 500, minY: 300, maxX: 2500, maxY: 1500 });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    activeCleanup = () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    };

    const renderMinimap = (layout: ArchivalDiagramLayout): void => {
      act(() => {
        root.render(
          <TreeMinimap
            layout={layout}
            spotlight={null}
            selectedPersonId={null}
            anchorPersonId={null}
            getViewportSnapshot={getViewportSnapshot}
            subscribeTransform={subscribeTransform}
            onNavigateToPoint={onNavigateToPoint}
            onPanBy={onPanBy}
            onFit={onFit}
          />
        );
      });
    };

    // Collapsed on mobile: does not subscribe
    renderMinimap(layoutA);
    expect(listeners.size).toBe(0);
    expect(container.querySelector('.tree-minimap-viewport')).toBeNull();

    // Expand: subscribes and seeds viewport rect immediately
    const toggleBtn = container.querySelector<HTMLButtonElement>('.tree-minimap-toggle');
    act(() => {
      toggleBtn?.click();
    });
    expect(listeners.size).toBe(1);
    const viewportRect = container.querySelector<SVGRectElement>('.tree-minimap-viewport');
    expect(viewportRect?.getAttribute('x')).toBe('240');
    expect(viewportRect?.getAttribute('y')).toBe('120');
    expect(viewportRect?.getAttribute('width')).toBe('600');
    expect(viewportRect?.getAttribute('height')).toBe('400');

    // Change layout.bounds: re-syncs viewport rect clamped to new bounds
    renderMinimap(layoutB);
    expect(viewportRect?.getAttribute('x')).toBe('500');
    expect(viewportRect?.getAttribute('y')).toBe('300');

    // Collapse again: unsubscribes
    act(() => {
      toggleBtn?.click();
    });
    expect(listeners.size).toBe(0);
  });

  it('skips re-rendering when parent re-renders with stable props', () => {
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true, writable: true });

    const layout = makeLayout(30);
    const snapshot: ViewportSnapshot = {
      pan: { x: 0, y: 0 },
      zoom: 1,
      viewportWidth: 800,
      viewportHeight: 600,
    };
    const getViewportSnapshot = vi.fn(() => snapshot);
    const subscribeTransform = vi.fn(() => () => {});
    const onNavigateToPoint = vi.fn();
    const onPanBy = vi.fn();
    const onFit = vi.fn();
    const accessibleNameSpy = vi.spyOn(accessibleNameMod, 'buildAccessibleName');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    activeCleanup = () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    };

    try {
      act(() => {
        root.render(
          <ParentRerenderHarness
            layout={layout}
            getViewportSnapshot={getViewportSnapshot}
            subscribeTransform={subscribeTransform}
            onNavigateToPoint={onNavigateToPoint}
            onPanBy={onPanBy}
            onFit={onFit}
          />
        );
      });
      const initialCalls = accessibleNameSpy.mock.calls.filter(
        ([, context]) => context === 'expand overview minimap'
      ).length;
      expect(initialCalls).toBe(1);

      const rerenderBtn = container.querySelector<HTMLButtonElement>('.rerender-parent-btn');
      act(() => {
        rerenderBtn?.click();
        rerenderBtn?.click();
        rerenderBtn?.click();
      });
      expect(container.querySelector('[data-tick="3"]')).not.toBeNull();
      const afterCalls = accessibleNameSpy.mock.calls.filter(
        ([, context]) => context === 'expand overview minimap'
      ).length;
      expect(afterCalls).toBe(1);
    } finally {
      accessibleNameSpy.mockRestore();
    }
  });

  it('highlights kinshipPath nodes and dims non-path nodes when expanded', () => {
    const layout = makeLayout(6);
    const snapshot: ViewportSnapshot = {
      pan: { x: 0, y: 0 },
      zoom: 1,
      viewportWidth: 800,
      viewportHeight: 600,
    };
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
      root.render(
        <TreeMinimap
          layout={layout}
          spotlight={null}
          kinshipPath={{
            people: [layout.nodes[0]!.person, layout.nodes[1]!.person],
            personIds: new Set(['p_0', 'p_1']),
            hubUnionIds: new Set(),
            busUnionIds: new Set(),
            collapsedUnionIds: [],
            hasPersonOutsideModel: false,
          }}
          selectedPersonId={null}
          anchorPersonId={null}
          getViewportSnapshot={() => snapshot}
          subscribeTransform={() => () => {}}
          onNavigateToPoint={() => {}}
          onPanBy={() => {}}
          onFit={() => {}}
        />
      );
    });

    const toggleBtn = container.querySelector<HTMLButtonElement>('.tree-minimap-toggle');
    act(() => {
      toggleBtn?.click();
    });

    const nodeRects = [
      ...container.querySelectorAll<SVGRectElement>('.tree-minimap-svg rect:not(.tree-minimap-viewport)'),
    ];
    expect(nodeRects).toHaveLength(6);
    expect(nodeRects[0]?.getAttribute('fill')).toBe('var(--accent-primary)');
    expect(nodeRects[0]?.getAttribute('opacity')).toBe('0.9');
    expect(nodeRects[2]?.getAttribute('opacity')).toBe('0.3');

    // Exercise pointerdown/move/cancel, click stopPropagation, and '0' keyboard Fit + ArrowLeft/ArrowUp
    const onNavigate = vi.fn();
    const onPan = vi.fn();
    const onFit = vi.fn();
    act(() => {
      root.render(
        <TreeMinimap
          layout={layout}
          spotlight={null}
          selectedPersonId="p_0"
          anchorPersonId="p_1"
          getViewportSnapshot={() => snapshot}
          subscribeTransform={() => () => {}}
          onNavigateToPoint={onNavigate}
          onPanBy={onPan}
          onFit={onFit}
        />
      );
    });
    const surface = container.querySelector<HTMLButtonElement>('.tree-minimap-surface');
    const svg = container.querySelector<SVGSVGElement>('.tree-minimap-svg');
    if (svg) {
      svg.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: 0,
          height: 0,
          right: 0,
          bottom: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect;
    }
    act(() => {
      surface?.dispatchEvent(new MouseEvent('pointermove', { clientX: 55, clientY: 55, bubbles: true }));
      surface?.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
      surface?.dispatchEvent(new MouseEvent('pointercancel', { bubbles: true }));
      surface?.dispatchEvent(new MouseEvent('pointerdown', { clientX: 50, clientY: 50, bubbles: true }));
      surface?.dispatchEvent(new MouseEvent('pointermove', { clientX: 60, clientY: 60, bubbles: true }));
      surface?.dispatchEvent(new MouseEvent('pointercancel', { bubbles: true }));
      surface?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      surface?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      surface?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      surface?.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true }));
      surface?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    });
    expect(onNavigate).not.toHaveBeenCalled();
    expect(onPan).toHaveBeenCalledTimes(2);
    expect(onFit).toHaveBeenCalledTimes(1);
  });
});
