/** @vitest-environment jsdom */
import type { KinshipEdge, Person } from '@kinloom/core';
import type React from 'react';
import { act, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KinshipLoomLabelPlacement, KinshipLoomLayout } from '../../lib/tree/kinshipLoomModel.js';
import { TreeFanChart } from './TreeFanChart.js';
import { LOOM_MAX_ZOOM, LOOM_MIN_ZOOM, LOOM_ZOOM_STEP } from './treeKinshipLoomHelpers.js';
import { type KinshipLoomViewportState, useKinshipLoomViewport } from './useKinshipLoomViewport.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function makePerson(overrides: Partial<Person> & { id: string; slug: string; full_name: string }): Person {
  const parts = overrides.full_name.trim().split(/\s+/);
  return {
    given_name: parts[0] ?? overrides.full_name,
    surname: parts[parts.length - 1] ?? 'Jones',
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1850',
    death_edtf: '1920',
    birth_year: 1850,
    death_year: 1920,
    primary_place_id: null,
    event_count: 1,
    portrait_url: null,
    ...overrides,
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
  });
  return container;
}

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  vi.restoreAllMocks();
});

describe('TreeFanChart uncovered branches', () => {
  it('returns null when there are no people', () => {
    const container = mountEl(
      <TreeFanChart
        people={[]}
        kinship={[]}
        focalPersonId={null}
        selectedPersonId={null}
        familyLabel="Jones"
        onSelectPerson={vi.fn()}
        onChangeFocalPerson={vi.fn()}
      />
    );
    expect(container.innerHTML).toBe('');
  });

  it('handles single-person fan with long hub names, keyboard hub activation, and mobile default ring count', () => {
    const origWidth = window.innerWidth;
    const onSelectPerson = vi.fn();

    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 500 });
      const longSingleWord = makePerson({
        id: 'p_long',
        slug: 'long-name',
        full_name: 'Superlongsinglewordname',
        birth_edtf: '',
        death_edtf: '',
        birth_year: null,
        death_year: null,
      });

      const container = mountEl(
        <TreeFanChart
          people={[longSingleWord]}
          kinship={[]}
          focalPersonId={longSingleWord.id}
          selectedPersonId={null}
          familyLabel="Jones"
          onSelectPerson={onSelectPerson}
          onChangeFocalPerson={vi.fn()}
        />
      );

      expect(container.textContent).toContain('No parents recorded yet');
      expect(container.querySelector('.fan-family-strip')).toBeNull();
      // Mobile initializes ring count to 3
      const ring3 = [...container.querySelectorAll<HTMLButtonElement>('button.fan-chart-depth-btn')].find(
        (b) => b.textContent?.trim() === '3'
      );
      expect(ring3?.getAttribute('aria-pressed')).toBe('true');

      // Long single-word name truncated with ellipsis on a single line
      const hubNameTexts = [...container.querySelectorAll('text.fan-hub-name')].map((el) => el.textContent);
      expect(hubNameTexts).toHaveLength(1);
      expect(hubNameTexts[0]).toContain('…');

      const hub = container.querySelector<SVGGElement>('g.fan-hub-group');
      act(() => {
        hub?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        hub?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        hub?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
        hub?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(onSelectPerson).toHaveBeenCalledTimes(3);
      expect(onSelectPerson).toHaveBeenNthCalledWith(1, longSingleWord, false);
      expect(onSelectPerson).toHaveBeenNthCalledWith(2, longSingleWord, true);
      expect(onSelectPerson).toHaveBeenNthCalledWith(3, longSingleWord, true);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth });
    }
  });

  it('supports multi-gen selection, double-click recenter, keyboard activation, hover spotlight dimming, depth toggles, and family chips', () => {
    const focal = makePerson({
      id: 'p_focal',
      slug: 'alex-garcia',
      full_name: 'Verylongfirst Alex Garcia Extra',
      surname: 'Garcia',
      birth_year: 1920,
      death_year: 1995,
    });
    const father = makePerson({
      id: 'p_father',
      slug: 'father',
      full_name: 'Sidney Jones',
      surname: 'Garcia',
      birth_edtf: '',
      death_edtf: '',
      birth_year: null,
      death_year: null,
    });
    const mother = makePerson({
      id: 'p_mother',
      slug: 'mother',
      full_name: 'Zhang Wei',
      surname: 'Wei',
      birth_year: 1892,
      death_year: 1965,
    });
    const patGrand = makePerson({
      id: 'p_pg',
      slug: 'pat-grand',
      full_name: 'Taylor Brown',
      surname: 'Garcia',
      birth_year: 1860,
      death_year: 1930,
    });
    const spouse1 = makePerson({
      id: 'p_sp1',
      slug: 'sp-1',
      full_name: 'Morgan Lee',
      birth_year: 1922,
      death_year: 2000,
    });
    const spouse2 = makePerson({
      id: 'p_sp2',
      slug: 'sp-2',
      full_name: 'Relative Two',
      birth_year: 1924,
      death_year: 2002,
    });
    const child = makePerson({
      id: 'p_child',
      slug: 'child',
      full_name: 'Relative One',
      birth_year: 1950,
      death_year: 2020,
    });

    const kinship: KinshipEdge[] = [
      { from: father.id, to: focal.id, relation: 'parent' },
      { from: mother.id, to: focal.id, relation: 'parent' },
      { from: patGrand.id, to: father.id, relation: 'parent' },
      { from: focal.id, to: spouse1.id, relation: 'spouse' },
      { from: focal.id, to: spouse2.id, relation: 'spouse' },
      { from: focal.id, to: child.id, relation: 'parent' },
    ];

    const onSelectPerson = vi.fn();
    const onChangeFocalPerson = vi.fn();

    const container = mountEl(
      <TreeFanChart
        people={[focal, father, mother, patGrand, spouse1, spouse2, child]}
        kinship={kinship}
        focalPersonId={focal.id}
        selectedPersonId={father.id}
        familyLabel="Garcia"
        onSelectPerson={onSelectPerson}
        onChangeFocalPerson={onChangeFocalPerson}
      />
    );

    // Multi-word long focal name splits into 2 truncated lines
    const hubLines = [...container.querySelectorAll('text.fan-hub-name')].map((el) => el.textContent);
    expect(hubLines).toHaveLength(2);
    expect(hubLines[0]).toContain('…');

    expect(container.textContent).toContain('3 documented ancestors across 2 generations');
    expect(container.textContent).toContain('Spouses');
    expect(container.textContent).toContain('Children (1)');

    // Ring toggle switches depth buttons
    const depthButtons = [...container.querySelectorAll<HTMLButtonElement>('button.fan-chart-depth-btn')];
    const ring4Btn = depthButtons.find((b) => b.textContent?.trim() === '4');
    act(() => {
      ring4Btn?.click();
    });
    expect(ring4Btn?.getAttribute('aria-pressed')).toBe('true');

    // Interactive ancestor wedges
    const fatherWedge = container.querySelector<SVGGElement>('g.fan-wedge[aria-label^="Sidney Jones,"]');
    const motherWedge = container.querySelector<SVGGElement>('g.fan-wedge[aria-label^="Zhang Wei,"]');
    expect(fatherWedge?.classList.contains('is-selected')).toBe(true);

    // Click, double-click, keyboard Enter/Space/ignored key
    act(() => {
      fatherWedge?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      fatherWedge?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      fatherWedge?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      fatherWedge?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      fatherWedge?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    });
    expect(onSelectPerson).toHaveBeenCalledTimes(3);
    expect(onChangeFocalPerson).toHaveBeenCalledWith(father);

    // Hover highlights ancestor path and dims unrelated wedges; mouseout clears
    act(() => {
      fatherWedge?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(fatherWedge?.classList.contains('is-path-lit')).toBe(true);
    expect(motherWedge?.classList.contains('is-dimmed')).toBe(true);
    act(() => {
      fatherWedge?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(motherWedge?.classList.contains('is-dimmed')).toBe(false);

    // Family strip chips recenter on spouse/child
    const chips = [...container.querySelectorAll<HTMLButtonElement>('button.fan-family-chip')];
    const spouseChip = chips.find((c) => c.textContent?.includes('Morgan Lee'));
    const childChip = chips.find((c) => c.textContent?.includes('Relative One'));
    act(() => {
      spouseChip?.click();
      childChip?.click();
    });
    expect(onChangeFocalPerson).toHaveBeenCalledWith(spouse1);
    expect(onChangeFocalPerson).toHaveBeenCalledWith(child);
  });

  it('uses singular wording when exactly one ancestor exists across one generation', () => {
    const focal = makePerson({ id: 'solo_c', slug: 'solo-c', full_name: 'Alex Garcia' });
    const parent = makePerson({ id: 'solo_p', slug: 'solo-p', full_name: 'Sidney Jones' });
    const container = mountEl(
      <TreeFanChart
        people={[focal, parent]}
        kinship={[{ from: parent.id, to: focal.id, relation: 'parent' }]}
        focalPersonId={focal.id}
        selectedPersonId={null}
        familyLabel="Garcia"
        onSelectPerson={vi.fn()}
        onChangeFocalPerson={vi.fn()}
      />
    );
    expect(container.textContent).toContain('1 documented ancestor across 1 generation');
    expect(container.textContent).not.toContain('Spouse');
  });
});

interface ViewportHarnessProps {
  readonly layout: KinshipLoomLayout;
  readonly selectedPersonId?: string | null;
  readonly focusedPersonId?: string | null;
  readonly labelPlacements?: ReadonlyMap<string, KinshipLoomLabelPlacement>;
  readonly onState: (state: KinshipLoomViewportState) => void;
  readonly attachRefs?: (refs: { wrap: HTMLDivElement | null; svg: SVGSVGElement | null }) => void;
}

const ViewportHarness: React.FC<ViewportHarnessProps> = ({
  layout,
  selectedPersonId = null,
  focusedPersonId = null,
  labelPlacements,
  onState,
  attachRefs,
}) => {
  const scrollWrapRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const placementsRef = useRef<ReadonlyMap<string, KinshipLoomLabelPlacement>>(labelPlacements ?? new Map());
  const state = useKinshipLoomViewport({
    layout,
    selectedPersonId,
    focusedPersonId,
    labelPlacementsRef: placementsRef,
    scrollWrapRef,
    svgRef,
  });
  useEffect(() => {
    onState(state);
  });
  return (
    <div
      ref={(el) => {
        scrollWrapRef.current = el;
        attachRefs?.({ wrap: el, svg: svgRef.current });
      }}
      data-testid="wrap"
      onTouchStart={state.handleTouchStart}
      onTouchMove={state.handleTouchMove}
      onTouchEnd={state.handleTouchEnd}
    >
      <svg
        ref={(el) => {
          svgRef.current = el;
          attachRefs?.({ wrap: scrollWrapRef.current, svg: el });
        }}
        data-testid="svg"
        style={state.svgStyle}
      />
    </div>
  );
};

describe('useKinshipLoomViewport uncovered branches', () => {
  function makeLayout(width = 960, height = 640): KinshipLoomLayout {
    const p1 = makePerson({ id: 'node_1', slug: 'node-1', full_name: 'Alex Garcia' });
    return {
      nodes: [
        {
          person: p1,
          x: 880,
          y: 590,
          effectiveYear: 1900,
          isEstimatedYear: false,
          branchKey: 'garcia',
          generation: 0,
          isAnchor: true,
        },
      ],
      threads: [],
      decadeTicks: [],
      branchOrder: ['garcia'],
      minYear: 1900,
      maxYear: 1950,
      width,
      height,
    };
  }

  it('handles zoom in/out clamping, fit toggle, window resize, and ResizeObserver scaling', () => {
    const origWidth = window.innerWidth;
    const origResizeObserver = globalThis.ResizeObserver;
    let observerCallback: (() => void) | null = null;
    const disconnectSpy = vi.fn();

    class MockResizeObserver {
      constructor(cb: () => void) {
        observerCallback = cb;
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {
        disconnectSpy();
      }
    }

    const latest: { current: KinshipLoomViewportState | null } = { current: null };
    try {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: 1200,
      });
      Object.defineProperty(globalThis, 'ResizeObserver', {
        configurable: true,
        writable: true,
        value: MockResizeObserver,
      });

      const container = mountEl(
        <ViewportHarness
          layout={makeLayout(1000, 600)}
          onState={(s) => {
            latest.current = s;
          }}
        />
      );
      const svg = container.querySelector<SVGSVGElement>('svg[data-testid="svg"]');
      expect(latest.current).not.toBeNull();
      expect(latest.current?.zoomMode).toBe('auto');
      expect(latest.current?.isCompactViewport).toBe(false);
      expect(latest.current?.svgStyle).toEqual({ width: '1000px', height: '600px' });

      // Zoom in multiple times clamps at LOOM_MAX_ZOOM
      for (let i = 0; i < 8; i += 1) {
        act(() => {
          latest.current?.handleZoomIn();
        });
      }
      expect(latest.current?.zoomMode).toBe('custom');
      expect(latest.current?.zoomScale).toBe(LOOM_MAX_ZOOM);

      // Zoom out multiple times clamps at LOOM_MIN_ZOOM
      for (let i = 0; i < 12; i += 1) {
        act(() => {
          latest.current?.handleZoomOut();
        });
      }
      expect(latest.current?.zoomScale).toBe(LOOM_MIN_ZOOM);

      // Fit mode clears inline svgStyle and resets zoomScale to 1
      act(() => {
        latest.current?.handleToggleFit();
      });
      expect(latest.current?.isFitMode).toBe(true);
      expect(latest.current?.zoomScale).toBe(1);
      expect(latest.current?.svgStyle).toBeUndefined();

      // ResizeObserver updates measuredSvgScale and recalculates hitRadius in fit mode
      if (svg) {
        vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
          top: 0,
          bottom: 300,
          left: 0,
          right: 500,
          width: 500,
          height: 300,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });
      }
      act(() => {
        observerCallback?.();
      });
      expect(latest.current?.hitRadius).toBe(34);

      // Resize window crosses compact breakpoint
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 480 });
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(latest.current?.isCompactViewport).toBe(true);

      // Toggle fit back to auto
      act(() => {
        latest.current?.handleToggleFit();
      });
      expect(latest.current?.zoomMode).toBe('auto');
      expect(latest.current?.svgStyle).toEqual({ width: '1000px', height: '600px' });

      // Single-step zoom in matches LOOM_ZOOM_STEP
      act(() => {
        latest.current?.handleZoomIn();
      });
      expect(latest.current?.zoomScale).toBe(LOOM_ZOOM_STEP);

      // Unmount disconnects ResizeObserver
      cleanups.pop()?.();
      expect(disconnectSpy).toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: origWidth });
      Object.defineProperty(globalThis, 'ResizeObserver', {
        configurable: true,
        writable: true,
        value: origResizeObserver,
      });
    }
  });

  it('handles pinch-to-zoom touch start/move/end gestures and ignores single-touch gestures', () => {
    const latest: { current: KinshipLoomViewportState | null } = { current: null };
    mountEl(
      <ViewportHarness
        layout={makeLayout(960, 640)}
        onState={(s) => {
          latest.current = s;
        }}
      />
    );

    const makeTouchEvent = (points: ReadonlyArray<{ clientX: number; clientY: number }>) => {
      const touches = points.map((p) => ({
        clientX: p.clientX,
        clientY: p.clientY,
      })) as unknown as React.TouchList;
      return { touches } as React.TouchEvent<HTMLDivElement>;
    };

    // Single touch ignored
    act(() => {
      latest.current?.handleTouchStart(makeTouchEvent([{ clientX: 10, clientY: 10 }]));
      latest.current?.handleTouchMove(makeTouchEvent([{ clientX: 100, clientY: 100 }]));
    });
    expect(latest.current?.zoomMode).toBe('auto');
    expect(latest.current?.zoomScale).toBe(1);

    // Two-finger spread doubles distance (initial 100px -> 150px => 1.5x)
    act(() => {
      latest.current?.handleTouchStart(
        makeTouchEvent([
          { clientX: 0, clientY: 0 },
          { clientX: 100, clientY: 0 },
        ])
      );
      latest.current?.handleTouchMove(
        makeTouchEvent([
          { clientX: 0, clientY: 0 },
          { clientX: 150, clientY: 0 },
        ])
      );
    });
    expect(latest.current?.zoomMode).toBe('custom');
    expect(latest.current?.zoomScale).toBe(1.5);

    // TouchEnd with 2 fingers still down keeps pinch active
    act(() => {
      latest.current?.handleTouchEnd(
        makeTouchEvent([
          { clientX: 0, clientY: 0 },
          { clientX: 150, clientY: 0 },
        ])
      );
      latest.current?.handleTouchMove(
        makeTouchEvent([
          { clientX: 0, clientY: 0 },
          { clientX: 200, clientY: 0 },
        ])
      );
    });
    expect(latest.current?.zoomScale).toBe(2);

    // TouchEnd with < 2 fingers clears pinch state so subsequent move is ignored
    act(() => {
      latest.current?.handleTouchEnd(makeTouchEvent([{ clientX: 0, clientY: 0 }]));
      latest.current?.handleTouchMove(
        makeTouchEvent([
          { clientX: 0, clientY: 0 },
          { clientX: 50, clientY: 0 },
        ])
      );
    });
    expect(latest.current?.zoomScale).toBe(2);
  });

  it('skips ResizeObserver gracefully when absent or width is 0, and scrolls focused person into view', () => {
    const origResizeObserver = globalThis.ResizeObserver;
    try {
      Object.defineProperty(globalThis, 'ResizeObserver', {
        configurable: true,
        writable: true,
        value: undefined,
      });

      const scrollToSpy = vi.fn();
      const wrapRefHolder: { wrap: HTMLDivElement | null; svg: SVGSVGElement | null } = {
        wrap: null,
        svg: null,
      };
      const placements = new Map<string, KinshipLoomLabelPlacement>([
        [
          'node_1',
          {
            personId: 'node_1',
            x: 840,
            y: 590,
            textAnchor: 'end',
            boxX: 760,
            boxY: 578,
            width: 80,
            height: 24,
            hasLeader: false,
          },
        ],
      ]);

      mountEl(<ViewportHarness layout={makeLayout(0, 0)} onState={() => {}} />);

      mountEl(
        <ViewportHarness
          layout={makeLayout(960, 640)}
          focusedPersonId="node_1"
          labelPlacements={placements}
          onState={() => {}}
          attachRefs={(refs) => {
            wrapRefHolder.wrap = refs.wrap;
            wrapRefHolder.svg = refs.svg;
            if (refs.wrap) {
              refs.wrap.scrollTo = scrollToSpy;
              Object.defineProperty(refs.wrap, 'clientWidth', { configurable: true, value: 400 });
              Object.defineProperty(refs.wrap, 'clientHeight', { configurable: true, value: 300 });
              Object.defineProperty(refs.wrap, 'scrollWidth', { configurable: true, value: 960 });
              Object.defineProperty(refs.wrap, 'scrollHeight', { configurable: true, value: 640 });
              refs.wrap.getBoundingClientRect = () => ({
                top: 0,
                bottom: 300,
                left: 0,
                right: 400,
                width: 400,
                height: 300,
                x: 0,
                y: 0,
                toJSON: () => ({}),
              });
            }
            if (refs.svg) {
              refs.svg.getBoundingClientRect = () => ({
                top: 0,
                bottom: 640,
                left: 0,
                right: 960,
                width: 960,
                height: 640,
                x: 0,
                y: 0,
                toJSON: () => ({}),
              });
            }
          }}
        />
      );
      expect(scrollToSpy).toHaveBeenCalled();
    } finally {
      Object.defineProperty(globalThis, 'ResizeObserver', {
        configurable: true,
        writable: true,
        value: origResizeObserver,
      });
    }
  });
});
