/** @vitest-environment jsdom */
import type { Person } from '@kinloom/core';
import React, { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ArchivalDiagramLayout,
  DiagramBounds,
  DiagramEarlyLossStrip,
  DiagramUnionHub,
} from '../../lib/archivalTreeModel.js';
import {
  areCanvasEarlyLossStripsEqual,
  CanvasEarlyLossStrip,
  CanvasUnionHub,
} from './TreeCanvasOverlaysLayer.js';
import { TreeOrthogonalCanvas } from './TreeOrthogonalCanvas.js';
import {
  areFocusedTargetsEqual,
  type FocusedCanvasTarget,
  prepareDiagramNodes,
  resolveFocusedCanvasTarget,
  useCulledDiagramLayers,
  useFocusedCanvasTarget,
  useQuantizedCullRect,
} from './useTreeCanvasCulling.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function makePerson(id: string, fullName: string): Person {
  const parts = fullName.split(' ');
  return {
    id,
    slug: id,
    full_name: fullName,
    given_name: parts[0] ?? fullName,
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
    primary_place_id: null,
  };
}

const FocusHarness: React.FC<{
  readonly enabled: boolean;
  readonly onSnapshot: (target: FocusedCanvasTarget | null, cullRect: DiagramBounds | null) => void;
}> = ({ enabled, onSnapshot }) => {
  const cullRect = useQuantizedCullRect(undefined, undefined);
  const { focusedTarget, handleSvgFocusCapture, handleSvgBlurCapture } = useFocusedCanvasTarget(enabled);
  useEffect(() => {
    onSnapshot(focusedTarget, cullRect);
  }, [cullRect, focusedTarget, onSnapshot]);
  return React.createElement(
    'div',
    null,
    React.createElement(
      'svg',
      {
        'data-testid': 'canvas',
        onFocusCapture: handleSvgFocusCapture,
        onBlurCapture: handleSvgBlurCapture,
      },
      React.createElement('g', { tabIndex: 0, 'data-person-id': 'p_a' }),
      React.createElement('g', { tabIndex: 0, 'data-person-id': 'p_b' })
    ),
    React.createElement('button', { type: 'button', id: 'outside' }, 'Outside')
  );
};

const CullingHarness: React.FC<{
  readonly layout: ArchivalDiagramLayout;
  readonly preparedNodes: ReturnType<typeof prepareDiagramNodes>;
  readonly cullRect: DiagramBounds | null;
  readonly focusedTarget: FocusedCanvasTarget | null;
  readonly selectedPersonId: string | null;
  readonly anchorPersonId: string | null;
  readonly kinshipPathPersonIds: ReadonlySet<string> | null;
  readonly onResult: (result: ReturnType<typeof useCulledDiagramLayers>) => void;
}> = ({
  layout,
  preparedNodes,
  cullRect,
  focusedTarget,
  selectedPersonId,
  anchorPersonId,
  kinshipPathPersonIds,
  onResult,
}) => {
  const result = useCulledDiagramLayers({
    layout,
    preparedNodes,
    cullRect,
    selectedPersonId,
    anchorPersonId,
    kinshipPathPersonIds,
    focusedTarget,
  });
  useEffect(() => {
    onResult(result);
  }, [onResult, result]);
  return null;
};

let container: HTMLDivElement | null = null;

afterEach(() => {
  if (container) {
    container.remove();
    container = null;
  }
});

describe('useTreeCanvasCulling helpers and hooks', () => {
  it('resolves focused canvas targets for non-elements, unknown elements, and all target kinds', () => {
    expect(resolveFocusedCanvasTarget(null)).toBeNull();
    expect(resolveFocusedCanvasTarget(window)).toBeNull();

    const plain = document.createElement('div');
    expect(resolveFocusedCanvasTarget(plain)).toBeNull();

    const earlyStrip = document.createElement('g');
    earlyStrip.setAttribute('class', 'tree-diagram-early-strip');
    earlyStrip.setAttribute('data-union-id', 'u_early');
    const earlyChild = document.createElement('rect');
    earlyStrip.appendChild(earlyChild);
    expect(resolveFocusedCanvasTarget(earlyChild)).toEqual({
      kind: 'early-strip',
      unionId: 'u_early',
    });

    const personEl = document.createElement('g');
    personEl.setAttribute('data-person-id', 'p_1');
    expect(resolveFocusedCanvasTarget(personEl)).toEqual({
      kind: 'person',
      id: 'p_1',
    });

    const toggleEl = document.createElement('g');
    toggleEl.setAttribute('data-sibling-toggle-union-id', 'u_sib');
    expect(resolveFocusedCanvasTarget(toggleEl)).toEqual({
      kind: 'sibling-toggle',
      unionId: 'u_sib',
    });
  });

  it('compares focused canvas targets across all combinations', () => {
    const p1: FocusedCanvasTarget = { kind: 'person', id: 'p_1' };
    const p1Copy: FocusedCanvasTarget = { kind: 'person', id: 'p_1' };
    const p2: FocusedCanvasTarget = { kind: 'person', id: 'p_2' };
    const strip1: FocusedCanvasTarget = { kind: 'early-strip', unionId: 'u_1' };
    const strip1Copy: FocusedCanvasTarget = { kind: 'early-strip', unionId: 'u_1' };
    const strip2: FocusedCanvasTarget = { kind: 'early-strip', unionId: 'u_2' };
    const toggle1: FocusedCanvasTarget = { kind: 'sibling-toggle', unionId: 'u_1' };

    expect(areFocusedTargetsEqual(null, null)).toBe(true);
    expect(areFocusedTargetsEqual(p1, p1)).toBe(true);
    expect(areFocusedTargetsEqual(p1, null)).toBe(false);
    expect(areFocusedTargetsEqual(null, p1)).toBe(false);
    expect(areFocusedTargetsEqual(p1, strip1)).toBe(false);
    expect(areFocusedTargetsEqual(strip1, toggle1)).toBe(false);
    expect(areFocusedTargetsEqual(p1, p1Copy)).toBe(true);
    expect(areFocusedTargetsEqual(p1, p2)).toBe(false);
    expect(areFocusedTargetsEqual(strip1, strip1Copy)).toBe(true);
    expect(areFocusedTargetsEqual(strip1, strip2)).toBe(false);
  });

  it('handles disabled culling and focus/blur transitions inside and outside the SVG', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    let latestTarget: FocusedCanvasTarget | null = null;
    let latestCullRect: DiagramBounds | null = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
    const onSnapshot = (target: FocusedCanvasTarget | null, cullRect: DiagramBounds | null) => {
      latestTarget = target;
      latestCullRect = cullRect;
    };

    act(() => {
      root.render(React.createElement(FocusHarness, { enabled: false, onSnapshot }));
    });
    expect(latestCullRect).toBeNull();

    const personA = container.querySelector('[data-person-id="p_a"]') as SVGGElement;
    const personB = container.querySelector('[data-person-id="p_b"]') as SVGGElement;
    const outside = container.querySelector('#outside') as HTMLButtonElement;

    // Disabled mode ignores focus and blur capture
    act(() => {
      personA.focus();
      outside.focus();
    });
    expect(latestTarget).toBeNull();

    // Enable culling and exercise focus, same-target focus, internal blur, and external blur
    act(() => {
      root.render(React.createElement(FocusHarness, { enabled: true, onSnapshot }));
    });
    act(() => {
      personA.focus();
    });
    expect(latestTarget).toEqual({ kind: 'person', id: 'p_a' });

    // Focusing another element inside SVG keeps focus pinned without clearing to null
    act(() => {
      personB.focus();
    });
    expect(latestTarget).toEqual({ kind: 'person', id: 'p_b' });

    // Moving focus outside clears focusedTarget to null; blurring SVG when already null keeps null
    act(() => {
      outside.focus();
    });
    expect(latestTarget).toBeNull();
    const svg = container.querySelector('svg[data-testid="canvas"]') as SVGSVGElement;
    act(() => {
      svg.dispatchEvent(new FocusEvent('blur', { bubbles: false, relatedTarget: null }));
    });
    expect(latestTarget).toBeNull();

    act(() => {
      root.unmount();
    });
  });

  it('pins focused early-loss strips, selected early-loss chips, focused sibling toggles, anchor/kinship nodes, and resolves portraits', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const p1 = makePerson('p_1', 'Sidney Jones');
    const p2 = makePerson('p_2', 'Alex Garcia');
    const earlyChild = makePerson('p_early', 'Baby Jones');
    const layout: ArchivalDiagramLayout = {
      bounds: { minX: 0, minY: 0, maxX: 2000, maxY: 1000 },
      byId: new Map(),
      genBands: [],
      nodes: [
        {
          person: p1,
          x: 100,
          y: 100,
          width: 180,
          height: 60,
          gen: 0,
          isDirect: true,
          placement: 'rank',
          unionId: null,
        },
        {
          person: p2,
          x: 400,
          y: 100,
          width: 180,
          height: 60,
          gen: 0,
          isDirect: false,
          placement: 'rank',
          unionId: null,
        },
      ],
      buses: [],
      hangingRails: [],
      earlyLossStrips: [
        {
          unionId: 'u_early_focused',
          parentIds: ['p_1'],
          stemFromX: 190,
          stemFromY: 160,
          x: 100,
          y: 220,
          width: 160,
          height: 60,
          chips: [{ person: earlyChild, unionId: 'u_early_focused', x: 110, y: 240, width: 120, height: 34 }],
        },
        {
          unionId: 'u_early_other',
          parentIds: ['p_2'],
          stemFromX: 490,
          stemFromY: 160,
          x: 400,
          y: 220,
          width: 160,
          height: 60,
          chips: [{ person: p2, unionId: 'u_early_other', x: 410, y: 240, width: 120, height: 34 }],
        },
      ],
      siblingToggles: [
        {
          unionId: 'u_toggle_focused',
          parentIds: ['p_1'],
          x: 100,
          y: 300,
          width: 120,
          height: 30,
          stemFromX: 160,
          stemFromY: 280,
          hiddenCount: 2,
          totalCollateralCount: 2,
          visibleChildCount: 1,
          mode: 'full',
          isExpanded: false,
          isDirect: true,
        },
        {
          unionId: 'u_toggle_other',
          parentIds: ['p_2'],
          x: 400,
          y: 300,
          width: 120,
          height: 30,
          stemFromX: 460,
          stemFromY: 280,
          hiddenCount: 1,
          totalCollateralCount: 1,
          visibleChildCount: 1,
          mode: 'full',
          isExpanded: false,
          isDirect: false,
        },
      ],
      hubs: [],
    };
    const preparedNodes = prepareDiagramNodes(
      layout.nodes,
      new Map([['p_1', 'media/sidney.jpg']]),
      '/archive/'
    );
    expect(preparedNodes[0]?.thumbUrl).toContain('media/sidney.jpg');
    expect(preparedNodes[1]?.thumbUrl).toBeNull();

    const resultBox: { current: ReturnType<typeof useCulledDiagramLayers> | null } = { current: null };
    const cullRect: DiagramBounds = { minX: 5000, minY: 5000, maxX: 5500, maxY: 5500 };
    const onResult = (result: ReturnType<typeof useCulledDiagramLayers>) => {
      resultBox.current = result;
    };

    // Pin focused early-loss strip, selected early-loss chip, anchor, and kinship node
    act(() => {
      root.render(
        React.createElement(CullingHarness, {
          layout,
          preparedNodes,
          cullRect,
          focusedTarget: { kind: 'early-strip', unionId: 'u_early_focused' },
          selectedPersonId: 'p_2',
          anchorPersonId: 'p_1',
          kinshipPathPersonIds: new Set(['p_2']),
          onResult,
        })
      );
    });
    expect(resultBox.current?.visibleEarlyLossStrips.map((s) => s.unionId)).toEqual([
      'u_early_focused',
      'u_early_other',
    ]);
    expect(resultBox.current?.visibleSiblingToggles).toEqual([]);
    expect(resultBox.current?.visibleNodes.map((n) => n.node.person.id)).toEqual(['p_1', 'p_2']);

    // Pin focused sibling toggle and cull unselected early-loss strips
    act(() => {
      root.render(
        React.createElement(CullingHarness, {
          layout,
          preparedNodes,
          cullRect,
          focusedTarget: { kind: 'sibling-toggle', unionId: 'u_toggle_focused' },
          selectedPersonId: null,
          anchorPersonId: null,
          kinshipPathPersonIds: new Set(['p_2']),
          onResult,
        })
      );
    });
    expect(resultBox.current?.visibleEarlyLossStrips).toEqual([]);
    expect(resultBox.current?.visibleSiblingToggles.map((t) => t.unionId)).toEqual(['u_toggle_focused']);
    expect(resultBox.current?.visibleNodes.map((n) => n.node.person.id)).toEqual(['p_2']);

    // Fallback to first prepared node when all nodes are culled and none are pinned
    act(() => {
      root.render(
        React.createElement(CullingHarness, {
          layout,
          preparedNodes,
          cullRect,
          focusedTarget: null,
          selectedPersonId: null,
          anchorPersonId: null,
          kinshipPathPersonIds: null,
          onResult,
        })
      );
    });
    expect(resultBox.current?.visibleNodes.map((n) => n.node.person.id)).toEqual(['p_1']);

    act(() => {
      root.unmount();
    });
  });

  it('compares CanvasEarlyLossStrip props accurately in areCanvasEarlyLossStripsEqual', () => {
    const child = makePerson('p_child', 'Baby Jones');
    const strip: DiagramEarlyLossStrip = {
      unionId: 'u_eq',
      parentIds: ['p_parent'],
      stemFromX: 150,
      stemFromY: 100,
      x: 100,
      y: 200,
      width: 160,
      height: 60,
      chips: [{ person: child, unionId: 'u_eq', x: 110, y: 220, width: 120, height: 34 }],
    };
    const onSelect = vi.fn();
    const base = {
      strip,
      selectedPersonId: null as string | null,
      highlightedIds: null as ReadonlySet<string> | null,
      onSelect,
      onFocusRect: undefined,
    };

    expect(areCanvasEarlyLossStripsEqual(base, { ...base })).toBe(true);
    expect(areCanvasEarlyLossStripsEqual(base, { ...base, onSelect: vi.fn() })).toBe(false);
    expect(areCanvasEarlyLossStripsEqual(base, { ...base, highlightedIds: new Set(['p_parent']) })).toBe(
      false
    );
    expect(areCanvasEarlyLossStripsEqual(base, { ...base, selectedPersonId: 'p_child' })).toBe(false);
    expect(areCanvasEarlyLossStripsEqual(base, { ...base, highlightedIds: new Set(['p_child']) })).toBe(
      false
    );
    expect(
      areCanvasEarlyLossStripsEqual(
        { ...base, highlightedIds: new Set(['p_parent', 'p_child']), selectedPersonId: 'p_child' },
        { ...base, highlightedIds: new Set(['p_parent', 'p_child']), selectedPersonId: 'p_child' }
      )
    ).toBe(true);
  });

  it('renders CanvasEarlyLossStrip connectors, keyboard/pointer interactions, CanvasUnionHub remarriages, and TreeOrthogonalCanvas kinshipPath', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const noGivenChild: Person = { ...makePerson('p_e1', 'Infant Jones'), given_name: '' };
    const selectedChild = makePerson('p_e2', 'Clara Jones');
    const makeStrip = (unionId: string, stemFromX: number, chipPerson: Person): DiagramEarlyLossStrip => ({
      unionId,
      parentIds: ['p_1'],
      stemFromX,
      stemFromY: 160,
      x: 100,
      y: 220,
      width: 160,
      height: 60,
      chips: [{ person: chipPerson, unionId, x: 110, y: 240, width: 120, height: 34 }],
    });

    const leftStemStrip = makeStrip('u_left', 40, noGivenChild);
    const rightStemStrip = makeStrip('u_right', 320, selectedChild);
    const remarriageHub: DiagramUnionHub = {
      union: {
        id: 'u_remarry',
        kind: 'couple',
        primaryPartnerId: 'p_1',
        secondaryPartnerId: 'p_2',
        partnerIds: ['p_1', 'p_2'],
        marriageOrder: 2,
        totalMarriagesForPrimary: 2,
        gen: 0,
        isDirect: true,
        allChildIds: [],
        visibleChildIds: [],
        hangingChildIds: [],
        collapsedSiblingIds: [],
        earlyLossChildIds: [],
        isExpanded: false,
      },
      x: 200,
      y: 130,
      leftX: 180,
      rightX: 220,
      connectorY: 130,
      leftPartnerId: 'p_1',
      rightPartnerId: 'p_2',
    };

    const onSelect = vi.fn();
    const onFocusRect = vi.fn();

    act(() => {
      root.render(
        React.createElement(
          'svg',
          null,
          React.createElement(CanvasEarlyLossStrip, {
            strip: leftStemStrip,
            selectedPersonId: null,
            highlightedIds: new Set(['p_1']),
            onSelect,
            onFocusRect,
          }),
          React.createElement(CanvasEarlyLossStrip, {
            strip: rightStemStrip,
            selectedPersonId: 'p_e2',
            highlightedIds: new Set(['p_e2']),
            onSelect,
            onFocusRect,
          }),
          React.createElement(CanvasUnionHub, { hub: remarriageHub, isLit: true }),
          React.createElement(CanvasUnionHub, { hub: remarriageHub, isLit: false })
        )
      );
    });

    const chip1 = container.querySelector('[data-person-id="p_e1"]') as SVGGElement;
    const chip2 = container.querySelector('[data-person-id="p_e2"]') as SVGGElement;
    expect(chip1).not.toBeNull();
    expect(chip2.getAttribute('aria-pressed')).toBe('true');
    expect(container.textContent).toContain('II');

    act(() => {
      chip1.focus();
      chip1.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      chip1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      chip1.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      chip1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      chip1.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }));
      chip1.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true }));
    });
    expect(onSelect).toHaveBeenCalledTimes(3);
    expect(onSelect).toHaveBeenNthCalledWith(1, noGivenChild, false);
    expect(onSelect).toHaveBeenNthCalledWith(2, noGivenChild, true);
    expect(onSelect).toHaveBeenNthCalledWith(3, noGivenChild, true);

    // Render TreeOrthogonalCanvas with kinshipPath to exercise kinshipPath highlight branches
    const p1 = makePerson('p_1', 'Sidney Jones');
    const p2 = makePerson('p_2', 'Alex Garcia');
    const layout: ArchivalDiagramLayout = {
      bounds: { minX: 0, minY: 0, maxX: 600, maxY: 400 },
      byId: new Map(),
      genBands: [],
      nodes: [
        {
          person: p1,
          x: 40,
          y: 80,
          width: 160,
          height: 54,
          gen: 0,
          isDirect: true,
          placement: 'rank',
          unionId: 'u_remarry',
        },
        {
          person: p2,
          x: 240,
          y: 80,
          width: 160,
          height: 54,
          gen: 0,
          isDirect: true,
          placement: 'rank',
          unionId: 'u_remarry',
        },
      ],
      buses: [],
      hangingRails: [],
      earlyLossStrips: [],
      siblingToggles: [],
      hubs: [remarriageHub],
    };

    act(() => {
      root.render(
        React.createElement(TreeOrthogonalCanvas, {
          layout,
          spotlight: null,
          kinshipPath: {
            people: [p1, p2],
            personIds: new Set(['p_1', 'p_2']),
            busUnionIds: new Set(['u_remarry']),
            hubUnionIds: new Set(['u_remarry']),
            collapsedUnionIds: [],
            hasPersonOutsideModel: false,
          },
          selectedPersonId: 'p_1',
          anchorPersonId: 'p_1',
          semanticZoom: 'detail',
          activeBranchLabel: 'Alder',
          personThumbMap: new Map(),
          baseUrl: '/',
          onSelectPerson: onSelect,
          onToggleUnionSiblings: vi.fn(),
          onFocusRect,
        })
      );
    });
    expect(container.querySelector('.tree-union-hub.is-lit')).not.toBeNull();

    act(() => {
      root.unmount();
    });
  });
});
