import { describe, expect, it } from 'vitest';
import { assignBrandesKopfX, assignBrandesKopfXWithStats, minItemSeparation } from './brandesKopf.js';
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

  it('converges PAVA relaxation before the sweep cap without 2-cycle oscillation and stays deterministic', () => {
    // 6-layer multi-branch graph with inner dummy segments, Type-1 conflicts, and isolated items.
    const layers: LayerItem[][] = [];
    const edges: LayeredGraph['edges'][number][] = [];
    const perLayer = 12;
    for (let l = 0; l < 6; l += 1) {
      const row: LayerItem[] = [];
      for (let i = 0; i < perLayer; i += 1) {
        if (l >= 1 && l <= 4 && (i === 3 || i === 8)) {
          row.push(makeDummyItem(`d_${l}_${i}`, l));
        } else {
          row.push(makeUnitItem(`u_${l}_${i}`, l, i % 3 === 0 ? 240 : 180));
        }
      }
      layers.push(row);
    }

    for (let l = 0; l < 5; l += 1) {
      const upper = layers[l] ?? [];
      const lower = layers[l + 1] ?? [];
      for (let i = 0; i < perLayer; i += 1) {
        const src = upper[i];
        const tgt = lower[i];
        if (!src || !tgt) continue;
        // Skip edges for one isolated unit and one isolated dummy to exercise isolated weight paths.
        if ((l === 0 && i === perLayer - 1) || (l === 1 && i === 8)) continue;
        const isInner = src.kind === 'dummy' && tgt.kind === 'dummy';
        edges.push({
          sourceId: src.id,
          targetId: tgt.id,
          sourceLayer: l,
          targetLayer: l + 1,
          sourcePortOffsetX: src.width / 2,
          targetPortOffsetX: tgt.width / 2,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: isInner,
          isDirect: true,
        });
        // Add cross-branch edges that cross inner dummy segments (creating Type-1 conflicts).
        if (src.kind === 'unit' && i + 2 < perLayer) {
          const crossTgt = lower[i + 2];
          if (crossTgt && crossTgt.kind === 'unit') {
            edges.push({
              sourceId: src.id,
              targetId: crossTgt.id,
              sourceLayer: l,
              targetLayer: l + 1,
              sourcePortOffsetX: src.width * 0.75,
              targetPortOffsetX: crossTgt.width * 0.25,
              sourcePortNorm: 0.25,
              targetPortNorm: -0.25,
              isInnerSegment: false,
              isDirect: true,
            });
          }
        }
      }
    }

    const graph: LayeredGraph = {
      layers,
      edges,
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };

    const run1 = assignBrandesKopfXWithStats(graph, 48);
    const run2 = assignBrandesKopfXWithStats(graph, 48);
    const plain = assignBrandesKopfX(graph, 48);

    // Must converge below 0.5 px before the 25-sweep cap (no 2-cycle oscillation).
    expect(run1.pavaStats.converged).toBe(true);
    expect(run1.pavaStats.sweepsRun).toBeLessThan(25);
    expect(run1.pavaStats.finalMaxDelta).toBeLessThan(0.5);
    expect(run1.pavaStats.sweepMaxDeltas.length).toBe(run1.pavaStats.sweepsRun);

    // 100% deterministic and identical to assignBrandesKopfX.
    expect([...run1.coords.entries()]).toEqual([...run2.coords.entries()]);
    expect([...run1.coords.entries()]).toEqual([...plain.entries()]);

    // Strict non-overlap on every layer.
    for (const layer of layers) {
      for (let i = 1; i < layer.length; i += 1) {
        const prev = layer[i - 1];
        const cur = layer[i];
        if (!prev || !cur) continue;
        const prevRight = (run1.coords.get(prev.id) ?? 0) + prev.width;
        const curLeft = run1.coords.get(cur.id) ?? 0;
        expect(curLeft).toBeGreaterThanOrEqual(prevRight + minItemSeparation(prev, cur));
      }
    }
  });

  it('handles empty, single-layer, and sparse-row graphs cleanly in assignBrandesKopfXWithStats', () => {
    const empty: LayeredGraph = {
      layers: [],
      edges: [],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };
    const emptyRes = assignBrandesKopfXWithStats(empty, 40);
    expect(emptyRes.coords.size).toBe(0);
    expect(emptyRes.pavaStats.sweepsRun).toBe(0);
    expect(emptyRes.pavaStats.converged).toBe(true);

    const singleLayer: LayeredGraph = {
      layers: [[makeUnitItem('s0', 0, 180), makeDummyItem('sd0', 0), makeUnitItem('s1', 0, 200)]],
      edges: [],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };
    const singleRes = assignBrandesKopfXWithStats(singleLayer, 24);
    expect(singleRes.coords.size).toBe(3);
    expect(singleRes.pavaStats.sweepsRun).toBe(0);
    expect(singleRes.pavaStats.converged).toBe(true);

    const sparseRows: LayeredGraph = {
      layers: [[makeUnitItem('top', 0, 200)], [], [makeUnitItem('bot', 2, 200)]],
      edges: [],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };
    const sparseRes = assignBrandesKopfXWithStats(sparseRows, 24);
    expect(sparseRes.coords.size).toBe(2);
    expect(sparseRes.pavaStats.converged).toBe(true);
    expect(sparseRes.pavaStats.sweepsRun).toBeLessThan(25);
  });

  it('handles 2-node layers, equal-target ties, varying widths, and non-finite port offsets or leftPad safely', () => {
    const layers: LayerItem[][] = [
      [makeUnitItem('p0', 0, 140), makeUnitItem('p1', 0, 320)],
      [makeUnitItem('c0', 1, 260), makeUnitItem('c1', 1, 160)],
    ];
    const graph: LayeredGraph = {
      layers,
      edges: [
        // Both children pull toward the exact same parent midpoint (tie case) plus non-finite port offsets.
        {
          sourceId: 'p0',
          targetId: 'c0',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: Number.NaN,
          targetPortOffsetX: Number.POSITIVE_INFINITY,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 'p0',
          targetId: 'c1',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 70,
          targetPortOffsetX: 80,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 'p1',
          targetId: 'c1',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 160,
          targetPortOffsetX: 80,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
      ],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };

    const res = assignBrandesKopfXWithStats(graph, Number.NaN);
    // Must run at least 2 sweeps (1 up + 1 down) when numLayers > 1 and stay bounded by 25.
    expect(res.pavaStats.sweepsRun).toBeGreaterThanOrEqual(2);
    expect(res.pavaStats.sweepsRun).toBeLessThanOrEqual(25);
    expect(res.pavaStats.converged).toBe(true);

    let minX = Number.POSITIVE_INFINITY;
    for (const x of res.coords.values()) {
      expect(Number.isFinite(x)).toBe(true);
      if (x < minX) minX = x;
    }
    expect(minX).toBe(0);

    for (const layer of layers) {
      for (let i = 1; i < layer.length; i += 1) {
        const prev = layer[i - 1];
        const cur = layer[i];
        if (!prev || !cur) continue;
        const prevRight = (res.coords.get(prev.id) ?? 0) + prev.width;
        const curLeft = res.coords.get(cur.id) ?? 0;
        expect(curLeft).toBeGreaterThanOrEqual(prevRight + minItemSeparation(prev, cur));
      }
    }
  });

  it('accelerates PAVA convergence with adaptive PSOR and early-exit centering on a 10-layer multi-branch graph', () => {
    const layers: LayerItem[][] = [];
    const edges: LayeredGraph['edges'][number][] = [];
    const numLayers = 10;

    // Build an asymmetric 10-layer unit-only tree (no dummies) with wide fan-out in deeper layers
    // so horizontal coordinates must propagate across all 10 generations.
    for (let l = 0; l < numLayers; l += 1) {
      const count = 4 + l * 3;
      const row: LayerItem[] = [];
      for (let i = 0; i < count; i += 1) {
        row.push(makeUnitItem(`g${l}_u${i}`, l, i % 2 === 0 ? 220 : 180));
      }
      layers.push(row);
    }

    for (let l = 0; l < numLayers - 1; l += 1) {
      const upper = layers[l] ?? [];
      const lower = layers[l + 1] ?? [];
      for (let j = 0; j < lower.length; j += 1) {
        const parentIdx = Math.min(upper.length - 1, Math.floor((j * upper.length) / lower.length));
        const src = upper[parentIdx];
        const tgt = lower[j];
        if (!src || !tgt) continue;
        edges.push({
          sourceId: src.id,
          targetId: tgt.id,
          sourceLayer: l,
          targetLayer: l + 1,
          sourcePortOffsetX: src.width / 2,
          targetPortOffsetX: tgt.width / 2,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        });
      }
    }

    const graph: LayeredGraph = {
      layers,
      edges,
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };

    const run1 = assignBrandesKopfXWithStats(graph, 148);
    const run2 = assignBrandesKopfXWithStats(graph, 148);
    const plain = assignBrandesKopfX(graph, 148);

    // Adaptive PSOR must converge well below the 25-sweep cap and below 0.5 px.
    expect(run1.pavaStats.converged).toBe(true);
    expect(run1.pavaStats.sweepsRun).toBeGreaterThanOrEqual(2);
    expect(run1.pavaStats.sweepsRun).toBeLessThanOrEqual(16);
    expect(run1.pavaStats.finalMaxDelta).toBeLessThan(0.5);
    expect(run1.pavaStats.sweepMaxDeltas.length).toBe(run1.pavaStats.sweepsRun);

    // Deterministic output identical to assignBrandesKopfX.
    expect([...run1.coords.entries()]).toEqual([...run2.coords.entries()]);
    expect([...run1.coords.entries()]).toEqual([...plain.entries()]);

    // Finite coordinates, normalized to leftPad, and strict non-overlap on every layer.
    let minX = Number.POSITIVE_INFINITY;
    for (const x of run1.coords.values()) {
      expect(Number.isFinite(x)).toBe(true);
      if (x < minX) minX = x;
    }
    expect(minX).toBe(148);

    for (const layer of layers) {
      for (let i = 1; i < layer.length; i += 1) {
        const prev = layer[i - 1];
        const cur = layer[i];
        if (!prev || !cur) continue;
        const prevRight = (run1.coords.get(prev.id) ?? 0) + prev.width;
        const curLeft = run1.coords.get(cur.id) ?? 0;
        expect(curLeft).toBeGreaterThanOrEqual(prevRight + minItemSeparation(prev, cur));
      }
    }
  });
});
