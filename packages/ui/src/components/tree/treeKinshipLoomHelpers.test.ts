import type { Person } from '@kinloom/core';
import type React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { buildArchivalTreeModel } from '../../lib/archivalTreeModel.js';
import type {
  KinshipLoomLabelPlacement,
  KinshipLoomNode,
  KinshipLoomSpotlight,
} from '../../lib/tree/kinshipLoomModel.js';
import {
  computeEffectiveHitRadius,
  computePinchDistance,
  computePinchZoomScale,
  computeVisibleLabelIds,
  findClickedLoomPerson,
  getInitialLoomZoomMode,
  getIsCompactLoomViewport,
  LOOM_MAX_ZOOM,
  LOOM_MIN_ZOOM,
  refineLoomLabelPlacements,
  resolveFocalPersonId,
  scrollSelectedLoomNodeIntoView,
  sortLoomLabelsForRender,
  sortLoomNodesForRender,
} from './treeKinshipLoomHelpers.js';

function makePerson(id: string, fullName: string): Person {
  const parts = fullName.split(' ');
  return {
    id,
    slug: id,
    full_name: fullName,
    given_name: parts[0] ?? fullName,
    surname: parts[parts.length - 1] ?? 'Jones',
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1880',
    death_edtf: '1950',
    birth_year: 1880,
    death_year: 1950,
    primary_place_id: null,
    event_count: 1,
    portrait_url: null,
  };
}

function makeNode(id: string, x: number, y: number, isAnchor = false): KinshipLoomNode {
  return {
    person: makePerson(id, `Person ${id}`),
    x,
    y,
    effectiveYear: 1880,
    isEstimatedYear: false,
    branchKey: 'jones',
    generation: 0,
    isAnchor,
  };
}

function makePlacement(
  node: KinshipLoomNode,
  overrides: Partial<KinshipLoomLabelPlacement> = {}
): KinshipLoomLabelPlacement {
  const width = overrides.width ?? 110;
  const height = overrides.height ?? 18;
  const textAnchor = overrides.textAnchor ?? 'start';
  const x = overrides.x ?? (textAnchor === 'start' ? node.x + 10 : node.x - 10);
  const y = overrides.y ?? node.y;
  const boxX = overrides.boxX ?? (textAnchor === 'start' ? x - 3 : x - width + 3);
  const boxY = overrides.boxY ?? y - height / 2;
  return {
    personId: node.person.id,
    x,
    y,
    textAnchor,
    boxX,
    boxY,
    width,
    height,
    hasLeader: false,
    ...overrides,
  };
}

describe('treeKinshipLoomHelpers', () => {
  it('refines label placements across empty maps, clean labels, edge clipping, dot collisions, resting focal offsets, sweep fallback, and last-resort fallback', () => {
    const empty = refineLoomLabelPlacements({
      base: new Map(),
      nodes: [],
      width: 600,
      height: 400,
      focalPersonId: null,
      isSingleRestingFocal: false,
    });
    expect(empty.size).toBe(0);

    // Clean placement + missing node passthrough + resting focal offset (both y > 54 and y <= 54)
    const focalHigh = makeNode('p_focal_hi', 200, 120, true);
    const otherClean = makeNode('p_clean', 200, 260);
    const orphanPlacement = makePlacement(makeNode('p_orphan', 250, 300));
    const base1 = new Map<string, KinshipLoomLabelPlacement>([
      [otherClean.person.id, makePlacement(otherClean)],
      [focalHigh.person.id, makePlacement(focalHigh)],
      ['p_orphan', orphanPlacement],
    ]);
    const res1 = refineLoomLabelPlacements({
      base: base1,
      nodes: [focalHigh, otherClean],
      width: 600,
      height: 400,
      focalPersonId: focalHigh.person.id,
      isSingleRestingFocal: true,
    });
    expect(res1.get('p_orphan')).toEqual(orphanPlacement);
    expect(res1.get(otherClean.person.id)?.y).toBe(260);
    expect(res1.get(focalHigh.person.id)?.hasLeader).toBe(true);
    expect(res1.get(focalHigh.person.id)?.y).not.toBe(120);

    // Resting focal near top edge (y <= 54) shifts downward first
    const focalTop = makeNode('p_focal_top', 200, 30, true);
    const resTop = refineLoomLabelPlacements({
      base: new Map([[focalTop.person.id, makePlacement(focalTop)]]),
      nodes: [focalTop],
      width: 600,
      height: 400,
      focalPersonId: focalTop.person.id,
      isSingleRestingFocal: true,
    });
    expect(resTop.get(focalTop.person.id)?.y).toBe(52);

    // Right-edge clip flips anchor to 'end', and dot collision moves away from blocking dot
    const rightNode = makeNode('p_right', 550, 150);
    const blockerDot = makeNode('p_blocker', 480, 150);
    const resRight = refineLoomLabelPlacements({
      base: new Map([[rightNode.person.id, makePlacement(rightNode, { width: 100 })]]),
      nodes: [rightNode, blockerDot],
      width: 600,
      height: 400,
      focalPersonId: null,
      isSingleRestingFocal: false,
    });
    expect(resRight.get(rightNode.person.id)?.textAnchor).toBe('end');

    // Left-edge clip with tight canvas forces sweep fallback and last-resort fallback when all rows are occupied
    const stackedNodes = Array.from({ length: 12 }, (_, idx) =>
      makeNode(`p_stack_${idx}`, 120, 40 + (idx % 2) * 4)
    );
    const stackedBase = new Map<string, KinshipLoomLabelPlacement>(
      stackedNodes.map((n) => [n.person.id, makePlacement(n, { boxX: 20, width: 140, height: 26 })])
    );
    const resTight = refineLoomLabelPlacements({
      base: stackedBase,
      nodes: stackedNodes,
      width: 240,
      height: 120,
      focalPersonId: stackedNodes[0]!.person.id,
      isSingleRestingFocal: false,
    });
    expect(resTight.size).toBe(12);
    for (const n of stackedNodes) {
      expect(resTight.get(n.person.id)).toBeDefined();
    }
  });

  it('resolves focal person, visible labels, hit radius, render ordering, and pinch zoom math', () => {
    const n1 = makeNode('p1', 100, 100, false);
    const n2 = makeNode('p2', 200, 100, true);
    const n3 = makeNode('p3', 300, 100, false);

    expect(resolveFocalPersonId('p3', [n1, n2, n3], 'p1')).toBe('p3');
    expect(resolveFocalPersonId(null, [n1, n2, n3], 'p1')).toBe('p2');
    expect(resolveFocalPersonId(null, [n1, n3], 'p3')).toBe('p3');
    expect(resolveFocalPersonId(null, [n1, n3], 'missing')).toBe('p1');
    expect(resolveFocalPersonId(null, [], null)).toBeNull();

    // Small tree (<= 24 nodes): shows all labels
    const smallModel = buildArchivalTreeModel({
      people: [n1.person, n2.person, n3.person],
      kinship: [
        { from: 'p1', to: 'p2', relation: 'parent' },
        { from: 'p2', to: 'p3', relation: 'spouse' },
      ],
      mode: 'full',
    });
    expect(
      [
        ...computeVisibleLabelIds({
          nodes: [n1, n2, n3],
          spotlight: null,
          activeTraceId: null,
          focalPersonId: 'p2',
          isCompactViewport: false,
          model: smallModel,
        }),
      ].toSorted()
    ).toEqual(['p1', 'p2', 'p3']);

    // Large tree (> 24 nodes) in compact viewport: spotlight active vs resting
    const manyNodes = Array.from({ length: 26 }, (_, i) => makeNode(`m${i}`, 100 + i * 10, 100 + i * 5));
    const largeModel = buildArchivalTreeModel({
      people: manyNodes.map((n) => n.person),
      kinship: [
        { from: 'm0', to: 'm5', relation: 'parent' },
        { from: 'm5', to: 'm6', relation: 'spouse' },
        { from: 'm5', to: 'm7', relation: 'parent' },
        { from: 'm5', to: 'm8', relation: 'parent' },
        { from: 'm5', to: 'm9', relation: 'parent' },
        { from: 'm5', to: 'm10', relation: 'parent' },
      ],
      mode: 'full',
    });
    const spotlight: KinshipLoomSpotlight = {
      focusPersonId: 'm5',
      highlightedPersonIds: new Set(['m5', 'm6']),
      ancestorCount: 1,
      descendantCount: 4,
    };

    const compactLit = computeVisibleLabelIds({
      nodes: manyNodes,
      spotlight,
      activeTraceId: 'm5',
      focalPersonId: 'm5',
      isCompactViewport: true,
      model: largeModel,
    });
    expect([...compactLit].toSorted()).toEqual(['m0', 'm5', 'm6', 'm7', 'm8', 'm9']);

    const compactRest = computeVisibleLabelIds({
      nodes: manyNodes,
      spotlight: null,
      activeTraceId: null,
      focalPersonId: 'm5',
      isCompactViewport: true,
      model: largeModel,
    });
    expect([...compactRest].toSorted()).toEqual(['m0', 'm25', 'm5']);

    const desktopLarge = computeVisibleLabelIds({
      nodes: manyNodes,
      spotlight,
      activeTraceId: 'm5',
      focalPersonId: 'm1',
      isCompactViewport: false,
      model: largeModel,
    });
    expect([...desktopLarge].toSorted()).toEqual(['m1', 'm5', 'm6']);

    // Effective hit radius across fit/non-fit and measuredSvgScale
    expect(
      computeEffectiveHitRadius({
        isFitMode: false,
        isCompactViewport: false,
        layoutWidth: 1000,
        zoomScale: 2,
        measuredSvgScale: null,
      })
    ).toEqual({ effectiveRenderedScale: 2, hitRadius: 12 });
    expect(
      computeEffectiveHitRadius({
        isFitMode: true,
        isCompactViewport: false,
        layoutWidth: 1000,
        zoomScale: 1,
        measuredSvgScale: 0.5,
      })
    ).toEqual({ effectiveRenderedScale: 0.5, hitRadius: 34 });
    expect(
      computeEffectiveHitRadius({
        isFitMode: true,
        isCompactViewport: false,
        layoutWidth: 1000,
        zoomScale: 1,
        measuredSvgScale: null,
      })
    ).toEqual({ effectiveRenderedScale: 1, hitRadius: 24 });

    // Render sort orders
    const sortedNodes = sortLoomNodesForRender([n2, n1, n3], 'p2', new Set(['p3']));
    expect(sortedNodes.map((item) => item.node.person.id)).toEqual(['p1', 'p3', 'p2']);

    const placements = new Map<string, KinshipLoomLabelPlacement>([
      ['p1', makePlacement(n1)],
      ['p2', makePlacement(n2)],
      ['p3', makePlacement(n3)],
    ]);
    expect(sortLoomLabelsForRender([n1, n2, n3], placements, 'p1', 'p2').map((n) => n.person.id)).toEqual([
      'p3',
      'p2',
      'p1',
    ]);

    // Pinch distance and zoom scale clamping
    const oneTouch = { length: 1, 0: { clientX: 0, clientY: 0 } } as unknown as React.TouchList;
    const twoTouches = {
      length: 2,
      0: { clientX: 0, clientY: 0 },
      1: { clientX: 30, clientY: 40 },
    } as unknown as React.TouchList;
    expect(computePinchDistance(oneTouch)).toBeNull();
    expect(computePinchDistance(twoTouches)).toBe(50);
    expect(computePinchZoomScale(null, twoTouches)).toBeNull();
    expect(computePinchZoomScale({ initialDist: 5, initialScale: 1 }, twoTouches)).toBeNull();
    expect(computePinchZoomScale({ initialDist: 50, initialScale: 1 }, oneTouch)).toBeNull();
    expect(computePinchZoomScale({ initialDist: 25, initialScale: 1 }, twoTouches)).toBe(2);
    expect(computePinchZoomScale({ initialDist: 11, initialScale: 2 }, twoTouches)).toBe(LOOM_MAX_ZOOM);
    expect(computePinchZoomScale({ initialDist: 500, initialScale: 1 }, twoTouches)).toBe(LOOM_MIN_ZOOM);
  });

  it('finds clicked people via node proximity or label hit boxes, and handles viewport/scroll helpers', () => {
    const n1 = makeNode('p1', 100, 100);
    const n2 = makeNode('p2', 300, 200);
    const nodeById = new Map<string, KinshipLoomNode>([
      ['p1', n1],
      ['p2', n2],
    ]);
    const labelPlacements = new Map<string, KinshipLoomLabelPlacement>([
      ['p1', makePlacement(n1, { boxX: 110, boxY: 91, width: 100, height: 18 })],
      [
        'p_missing',
        makePlacement(makeNode('p_missing', 400, 300), { boxX: 400, boxY: 290, width: 80, height: 18 }),
      ],
    ]);

    expect(
      findClickedLoomPerson({
        svg: null,
        clientX: 100,
        clientY: 100,
        layoutWidth: 600,
        layoutHeight: 400,
        nodes: [n1],
        labelPlacements,
        nodeById,
      })
    ).toBeNull();

    const zeroSvg = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
    } as unknown as SVGSVGElement;
    expect(
      findClickedLoomPerson({
        svg: zeroSvg,
        clientX: 100,
        clientY: 100,
        layoutWidth: 600,
        layoutHeight: 400,
        nodes: [n1],
        labelPlacements,
        nodeById,
      })
    ).toBeNull();

    const svg = {
      getBoundingClientRect: () => ({ left: 10, top: 20, width: 600, height: 400 }),
    } as unknown as SVGSVGElement;

    // Click near node p1 snaps to node
    expect(
      findClickedLoomPerson({
        svg,
        clientX: 115,
        clientY: 125,
        layoutWidth: 600,
        layoutHeight: 400,
        nodes: [n1, n2],
        labelPlacements,
        nodeById,
      })
    ).toEqual({ person: n1.person, snappedToNode: true });

    // Click inside p1 label box (outside 28px node snap radius) matches label
    expect(
      findClickedLoomPerson({
        svg,
        clientX: 180,
        clientY: 120,
        layoutWidth: 600,
        layoutHeight: 400,
        nodes: [n1, n2],
        labelPlacements,
        nodeById,
      })
    ).toEqual({ person: n1.person, snappedToNode: false });

    // Click in empty space returns null
    expect(
      findClickedLoomPerson({
        svg,
        clientX: 550,
        clientY: 380,
        layoutWidth: 600,
        layoutHeight: 400,
        nodes: [n1, n2],
        labelPlacements,
        nodeById,
      })
    ).toBeNull();

    // Without window (Node environment), defaults are desktop 'auto' and non-compact
    expect(getInitialLoomZoomMode()).toBe('auto');
    expect(getIsCompactLoomViewport()).toBe(false);

    // Stub compact window to exercise mobile viewport checks and scrollSelectedLoomNodeIntoView
    const scrollTo = vi.fn();
    vi.stubGlobal('window', {
      innerWidth: 500,
      innerHeight: 700,
      matchMedia: () => ({ matches: true }),
    });
    expect(getInitialLoomZoomMode()).toBe('fit');
    expect(getIsCompactLoomViewport()).toBe(true);
    expect(
      computeEffectiveHitRadius({
        isFitMode: true,
        isCompactViewport: true,
        layoutWidth: 800,
        zoomScale: 1,
        measuredSvgScale: null,
      }).effectiveRenderedScale
    ).toBe(0.54);

    const wrap = {
      scrollTop: 10,
      scrollLeft: 20,
      clientWidth: 360,
      getBoundingClientRect: () => ({ left: 0, top: 60, width: 360, height: 500 }),
      scrollTo,
    } as unknown as HTMLDivElement;

    scrollSelectedLoomNodeIntoView({
      selectedPersonId: 'p2',
      wrap,
      svg,
      nodes: [n1, n2],
      layoutWidth: 600,
      layoutHeight: 400,
      zoomScale: 1,
    });
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'auto' }));

    // Fallback path when wrap.scrollTo is absent
    const legacyWrap = {
      scrollTop: 0,
      scrollLeft: 0,
      clientWidth: 360,
      getBoundingClientRect: () => ({ left: 0, top: 60, width: 360, height: 500 }),
    } as unknown as HTMLDivElement;
    scrollSelectedLoomNodeIntoView({
      selectedPersonId: 'p2',
      wrap: legacyWrap,
      svg: zeroSvg,
      nodes: [n1, n2],
      layoutWidth: 600,
      layoutHeight: 400,
      zoomScale: 1.5,
    });
    expect(legacyWrap.scrollLeft).toBeGreaterThan(0);

    // Early exits: missing node / null wrap / null selectedPersonId
    scrollSelectedLoomNodeIntoView({
      selectedPersonId: 'missing',
      wrap,
      svg,
      nodes: [n1],
      layoutWidth: 600,
      layoutHeight: 400,
      zoomScale: 1,
    });
    scrollSelectedLoomNodeIntoView({
      selectedPersonId: 'p1',
      wrap: null,
      svg,
      nodes: [n1],
      layoutWidth: 600,
      layoutHeight: 400,
      zoomScale: 1,
    });
    scrollSelectedLoomNodeIntoView({
      selectedPersonId: null,
      wrap,
      svg,
      nodes: [n1],
      layoutWidth: 600,
      layoutHeight: 400,
      zoomScale: 1,
    });

    // Desktop width (1280px) scrolls offscreen focused node + label pill into safe viewport
    const desktopScrollTo = vi.fn();
    vi.stubGlobal('window', {
      innerWidth: 1280,
      innerHeight: 800,
      matchMedia: () => ({ matches: false }),
    });
    const desktopWrap = {
      scrollTop: 0,
      scrollLeft: 0,
      clientWidth: 900,
      clientHeight: 600,
      scrollWidth: 1800,
      scrollHeight: 1200,
      getBoundingClientRect: () => ({ left: 0, top: 80, width: 900, height: 600, right: 900, bottom: 680 }),
      scrollTo: desktopScrollTo,
    } as unknown as HTMLDivElement;
    const zoomedSvg = {
      getBoundingClientRect: () => ({
        left: 0,
        top: 80,
        width: 1600,
        height: 1100,
        right: 1600,
        bottom: 1180,
      }),
    } as unknown as SVGSVGElement;
    const offscreenNode = makeNode('p_far', 540, 360);
    const farPlacement = makePlacement(offscreenNode, { boxX: 550, boxY: 350, width: 120, height: 18 });
    scrollSelectedLoomNodeIntoView({
      selectedPersonId: null,
      focusedPersonId: 'p_far',
      labelPlacements: new Map([['p_far', farPlacement]]),
      wrap: desktopWrap,
      svg: zoomedSvg,
      nodes: [n1, offscreenNode],
      layoutWidth: 600,
      layoutHeight: 400,
      zoomScale: 2,
    });
    expect(desktopScrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }));

    // Node already inside safe viewport triggers zero scroll
    desktopScrollTo.mockClear();
    const visibleNode = makeNode('p_vis', 120, 100);
    scrollSelectedLoomNodeIntoView({
      selectedPersonId: null,
      focusedPersonId: 'p_vis',
      wrap: desktopWrap,
      svg: zoomedSvg,
      nodes: [visibleNode],
      layoutWidth: 600,
      layoutHeight: 400,
      zoomScale: 2,
    });
    expect(desktopScrollTo).not.toHaveBeenCalled();
  });
});
