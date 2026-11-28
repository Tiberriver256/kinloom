import { describe, expect, it } from 'vitest';
import { assignBrandesKopfX, minItemSeparation } from './brandesKopf.js';
import type { LayeredGraph, LayerItem } from './layeredChannels.js';
import type { TreeFamilyUnit } from './types.js';

function makeUnitItem(id: string, layerIndex: number, width = 200): LayerItem {
  return {
    kind: 'unit',
    id,
    layerIndex,
    width,
    memberOffsetX: 0,
    unit: { id, orderedMemberIds: [id], unionIds: [] } as unknown as TreeFamilyUnit,
  };
}

function makeDummyItem(id: string, layerIndex: number): LayerItem {
  return {
    kind: 'dummy',
    id,
    layerIndex,
    width: 24,
    unionId: 'u',
    childId: 'c',
    sourceUnitId: 's',
    targetUnitId: 't',
  };
}

describe('brandesKopf behavioral branch coverage', () => {
  it('computes separation across unit-unit, unit-dummy, and dummy-dummy pairs and handles empty graphs', () => {
    const u = makeUnitItem('u1', 0);
    const d = makeDummyItem('d1', 0);
    expect(minItemSeparation(d, d)).toBeLessThan(minItemSeparation(d, u));
    expect(minItemSeparation(d, u)).toBeLessThan(minItemSeparation(u, u));

    const empty: LayeredGraph = {
      layers: [],
      edges: [],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };
    expect(assignBrandesKopfX(empty, 40).size).toBe(0);
  });

  it('assigns strictly non-overlapping X coordinates across inner dummy segments, Type-1 conflicts, and leaf centering', () => {
    const layers: LayerItem[][] = [
      [makeUnitItem('u0a', 0, 220), makeUnitItem('u0b', 0, 220), makeUnitItem('u0c', 0, 180)],
      [
        makeUnitItem('u1a', 1, 200),
        makeDummyItem('d1', 1),
        makeUnitItem('u1b', 1, 200),
        makeDummyItem('d2', 1),
        makeUnitItem('u1c', 1, 180),
      ],
      [
        makeUnitItem('u2a', 2, 180),
        makeDummyItem('d3', 2),
        makeUnitItem('u2b', 2, 180),
        makeUnitItem('u2c', 2, 180),
      ],
      [makeUnitItem('u3a', 3, 180), makeUnitItem('u3b', 3, 180), makeUnitItem('u3c', 3, 180)],
    ];

    const graph: LayeredGraph = {
      layers,
      edges: [
        // Standard edges
        {
          sourceId: 'u0a',
          targetId: 'u1a',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 110,
          targetPortOffsetX: 100,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 'u0a',
          targetId: 'd1',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 140,
          targetPortOffsetX: 12,
          sourcePortNorm: 0.1,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 'u0b',
          targetId: 'u1b',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 110,
          targetPortOffsetX: 100,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 'u0b',
          targetId: 'd2',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 160,
          targetPortOffsetX: 12,
          sourcePortNorm: 0.2,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 'u0c',
          targetId: 'u1c',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 90,
          targetPortOffsetX: 90,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        // Inner dummy segment from d1 -> d3 and crossing non-inner edges (Type-1 conflicts)
        {
          sourceId: 'd1',
          targetId: 'd3',
          sourceLayer: 1,
          targetLayer: 2,
          sourcePortOffsetX: 12,
          targetPortOffsetX: 12,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: true,
          isDirect: true,
        },
        {
          sourceId: 'u1a',
          targetId: 'u2b',
          sourceLayer: 1,
          targetLayer: 2,
          sourcePortOffsetX: 100,
          targetPortOffsetX: 90,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 'u1b',
          targetId: 'u2a',
          sourceLayer: 1,
          targetLayer: 2,
          sourcePortOffsetX: 100,
          targetPortOffsetX: 90,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 'd2',
          targetId: 'u2c',
          sourceLayer: 1,
          targetLayer: 2,
          sourcePortOffsetX: 12,
          targetPortOffsetX: 90,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        // Layer 2 -> 3 leaf units
        {
          sourceId: 'd3',
          targetId: 'u3a',
          sourceLayer: 2,
          targetLayer: 3,
          sourcePortOffsetX: 12,
          targetPortOffsetX: 90,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 'u2b',
          targetId: 'u3b',
          sourceLayer: 2,
          targetLayer: 3,
          sourcePortOffsetX: 90,
          targetPortOffsetX: 90,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 'u2c',
          targetId: 'u3c',
          sourceLayer: 2,
          targetLayer: 3,
          sourcePortOffsetX: 90,
          targetPortOffsetX: 90,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        // Unknown target edge to cover guard
        {
          sourceId: 'u2c',
          targetId: 'missing-node',
          sourceLayer: 2,
          targetLayer: 3,
          sourcePortOffsetX: 90,
          targetPortOffsetX: 90,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: false,
        },
      ],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };

    const coords = assignBrandesKopfX(graph, 32);
    expect(coords.size).toBe(15);
    for (const layer of layers) {
      for (let i = 1; i < layer.length; i += 1) {
        const prev = layer[i - 1]!;
        const cur = layer[i]!;
        const prevRight = (coords.get(prev.id) ?? 0) + prev.width;
        const curLeft = coords.get(cur.id) ?? 0;
        expect(curLeft).toBeGreaterThanOrEqual(prevRight + minItemSeparation(prev, cur) - 1);
      }
    }
  });
});
