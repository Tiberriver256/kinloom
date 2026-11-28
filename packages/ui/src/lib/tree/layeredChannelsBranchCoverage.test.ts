import { describe, expect, it } from 'vitest';
import {
  buildLayeredGraphWithDummyChannels,
  type LayeredGraph,
  type LayerItem,
  makeLayeredEdgeKey,
  minimizeLayeredCrossings,
} from './layeredChannels.js';
import type { ArchivalTreeModel, TreeFamilyUnit } from './types.js';

function makeDummyLayerItem(id: string, layerIndex: number): LayerItem {
  return {
    kind: 'dummy',
    id,
    layerIndex,
    width: 24,
    unionId: 'u1',
    childId: 'c1',
    sourceUnitId: 's1',
    targetUnitId: 't1',
  };
}

describe('layeredChannels behavioral branch coverage', () => {
  it('builds multi-generation dummy channels and handles direct vs skipped edges', () => {
    const unit0: TreeFamilyUnit = {
      id: 'unit-0',
      orderedMemberIds: ['p0', 'p0b'],
      unionIds: ['u0'],
    } as unknown as TreeFamilyUnit;
    const unit1: TreeFamilyUnit = {
      id: 'unit-1',
      orderedMemberIds: ['p1'],
      unionIds: [],
    } as unknown as TreeFamilyUnit;
    const unit2: TreeFamilyUnit = {
      id: 'unit-2',
      orderedMemberIds: ['p2'],
      unionIds: [],
    } as unknown as TreeFamilyUnit;

    const u0 = {
      id: 'u0',
      primaryPartnerId: 'p0',
      secondaryPartnerId: 'p0b',
      marriageOrder: 0,
      partnerIds: ['p0', 'p0b'],
      visibleChildIds: ['p1', 'p2', 'p0'],
      isDirect: true,
    };
    const model: ArchivalTreeModel = {
      generations: [{ units: [unit0] }, { units: [unit1] }, { units: [unit2] }],
      unions: [
        {
          id: 'u-empty',
          primaryPartnerId: 'p0',
          marriageOrder: 1,
          partnerIds: ['p0'],
          visibleChildIds: [],
          isDirect: false,
        },
        {
          id: 'u-missing-unit',
          primaryPartnerId: 'p9',
          marriageOrder: 0,
          partnerIds: ['p9'],
          visibleChildIds: ['p1'],
          isDirect: false,
        },
        u0,
      ],
      directPersonIds: new Set(['p1', 'p2']),
      unionsById: new Map([['u0', u0]]),
    } as unknown as ArchivalTreeModel;

    const graph = buildLayeredGraphWithDummyChannels(model, () => ({ width: 220, memberOffsetX: 10 }));
    expect(graph.edges.length).toBeGreaterThanOrEqual(3);
    expect(graph.dummyChainsByEdgeKey.has(makeLayeredEdgeKey('u0', 'p2'))).toBe(true);
    expect(graph.layers[1]?.some((item) => item.kind === 'dummy')).toBe(true);
  });

  it('minimizes crossings via barycenter sweeps, greedy switching, and 2-sided incremental sifting', () => {
    const trivial: LayeredGraph = {
      layers: [[makeDummyLayerItem('a', 0)]],
      edges: [],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };
    expect(minimizeLayeredCrossings(trivial)).toBe(trivial);

    const graph: LayeredGraph = {
      layers: [
        [
          makeDummyLayerItem('t0', 0),
          makeDummyLayerItem('t1', 0),
          makeDummyLayerItem('t2', 0),
          makeDummyLayerItem('t3', 0),
        ],
        [
          makeDummyLayerItem('m0', 1),
          makeDummyLayerItem('m1', 1),
          makeDummyLayerItem('m2', 1),
          makeDummyLayerItem('m-iso', 1),
          makeDummyLayerItem('m3', 1),
        ],
        [
          makeDummyLayerItem('b0', 2),
          makeDummyLayerItem('b1', 2),
          makeDummyLayerItem('b2', 2),
          makeDummyLayerItem('b3', 2),
        ],
      ],
      edges: [
        {
          sourceId: 't0',
          targetId: 'm3',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 10,
          targetPortOffsetX: 10,
          sourcePortNorm: -0.2,
          targetPortNorm: 0.2,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 't1',
          targetId: 'm2',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 10,
          targetPortOffsetX: 10,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 't2',
          targetId: 'm1',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 10,
          targetPortOffsetX: 10,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 't3',
          targetId: 'm0',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 10,
          targetPortOffsetX: 10,
          sourcePortNorm: 0.2,
          targetPortNorm: -0.2,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 't0',
          targetId: 'm1',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 10,
          targetPortOffsetX: 10,
          sourcePortNorm: 0.1,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: false,
        },
        {
          sourceId: 'm0',
          targetId: 'b3',
          sourceLayer: 1,
          targetLayer: 2,
          sourcePortOffsetX: 10,
          targetPortOffsetX: 10,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 'm1',
          targetId: 'b2',
          sourceLayer: 1,
          targetLayer: 2,
          sourcePortOffsetX: 10,
          targetPortOffsetX: 10,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 'm2',
          targetId: 'b1',
          sourceLayer: 1,
          targetLayer: 2,
          sourcePortOffsetX: 10,
          targetPortOffsetX: 10,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 'm3',
          targetId: 'b0',
          sourceLayer: 1,
          targetLayer: 2,
          sourcePortOffsetX: 10,
          targetPortOffsetX: 10,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 'm3',
          targetId: 'missing',
          sourceLayer: 1,
          targetLayer: 2,
          sourcePortOffsetX: 10,
          targetPortOffsetX: 10,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: false,
        },
      ],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };

    const minimized = minimizeLayeredCrossings(graph);
    expect(minimized.layers[0]).toHaveLength(4);
    expect(minimized.layers[1]).toHaveLength(5);
    expect(minimized.layers[2]).toHaveLength(4);
  });
});
