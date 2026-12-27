import type { KinshipEdge, Person } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { buildArchivalTreeModel, computeArchivalDiagramLayout } from '../archivalTreeModel.js';
import {
  applyOrientedCouplesAndPolish,
  buildLayeredGraphWithDummyChannels,
  type LayeredGraph,
  type LayerItem,
  makeLayeredEdgeKey,
  minimizeLayeredCrossings,
  minimizeLayeredCrossingsWithStats,
  orientCouplesTowardParents,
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

  it('matches reference pairwise crossing counts and exact node order across edge cases', () => {
    interface RefPortEdge {
      neighborIdx: number;
      neighborPortNorm: number;
      selfPortNorm: number;
    }

    function referenceCountPair(
      leftRefs: readonly RefPortEdge[],
      rightRefs: readonly RefPortEdge[],
      posInLayer: Int32Array
    ): number {
      let crossings = 0;
      for (const leftRef of leftRefs) {
        const aPos = (posInLayer[leftRef.neighborIdx] ?? 0) + leftRef.neighborPortNorm;
        for (const rightRef of rightRefs) {
          const bPos = (posInLayer[rightRef.neighborIdx] ?? 0) + rightRef.neighborPortNorm;
          if (aPos > bPos + 1e-6) {
            crossings += 1;
          }
        }
      }
      return crossings;
    }

    function referenceCountGraphCrossings(graph: LayeredGraph): number {
      const idToIdx = new Map<string, number>();
      const rows: number[][] = [];
      let totalItems = 0;
      for (const layer of graph.layers) {
        totalItems += layer.length;
      }
      const posInLayer = new Int32Array(totalItems);
      let cursor = 0;
      for (const layer of graph.layers) {
        const row: number[] = [];
        for (const [r, item] of layer.entries()) {
          idToIdx.set(item.id, cursor);
          row.push(cursor);
          posInLayer[cursor] = r;
          cursor += 1;
        }
        rows.push(row);
      }
      const downRefs: RefPortEdge[][] = Array.from({ length: totalItems }, () => []);
      for (const edge of graph.edges) {
        const s = idToIdx.get(edge.sourceId);
        const t = idToIdx.get(edge.targetId);
        if (s === undefined || t === undefined) continue;
        downRefs[s]!.push({
          neighborIdx: t,
          neighborPortNorm: edge.targetPortNorm,
          selfPortNorm: edge.sourcePortNorm,
        });
      }
      let total = 0;
      for (let l = 0; l < rows.length - 1; l += 1) {
        const row = rows[l]!;
        for (let i = 0; i < row.length; i += 1) {
          const aDown = downRefs[row[i]!]!;
          if (aDown.length === 0) continue;
          for (let j = i + 1; j < row.length; j += 1) {
            const bDown = downRefs[row[j]!]!;
            if (bDown.length === 0) continue;
            total += referenceCountPair(aDown, bDown, posInLayer);
          }
        }
      }
      return total;
    }

    function referenceMinimize(graph: LayeredGraph): LayeredGraph {
      const numLayers = graph.layers.length;
      let totalItems = 0;
      for (const layer of graph.layers) totalItems += layer.length;
      if (totalItems <= 1 || graph.edges.length === 0) return graph;

      const allItems: LayerItem[] = [];
      const idToIdx = new Map<string, number>();
      const rows: number[][] = [];
      const posInLayer = new Int32Array(totalItems);
      const bary = new Float64Array(totalItems);
      let cursor = 0;
      for (const layer of graph.layers) {
        const row: number[] = [];
        for (const [r, item] of layer.entries()) {
          allItems.push(item);
          idToIdx.set(item.id, cursor);
          row.push(cursor);
          posInLayer[cursor] = r;
          cursor += 1;
        }
        rows.push(row);
      }
      const upRefs: RefPortEdge[][] = Array.from({ length: totalItems }, () => []);
      const downRefs: RefPortEdge[][] = Array.from({ length: totalItems }, () => []);
      for (const edge of graph.edges) {
        const s = idToIdx.get(edge.sourceId);
        const t = idToIdx.get(edge.targetId);
        if (s === undefined || t === undefined) continue;
        downRefs[s]!.push({
          neighborIdx: t,
          neighborPortNorm: edge.targetPortNorm,
          selfPortNorm: edge.sourcePortNorm,
        });
        upRefs[t]!.push({
          neighborIdx: s,
          neighborPortNorm: edge.sourcePortNorm,
          selfPortNorm: edge.targetPortNorm,
        });
      }

      const countAll = (): number => {
        let total = 0;
        for (let l = 0; l < rows.length - 1; l += 1) {
          const row = rows[l]!;
          for (let i = 0; i < row.length; i += 1) {
            const aDown = downRefs[row[i]!]!;
            if (aDown.length === 0) continue;
            for (let j = i + 1; j < row.length; j += 1) {
              const bDown = downRefs[row[j]!]!;
              if (bDown.length === 0) continue;
              total += referenceCountPair(aDown, bDown, posInLayer);
            }
          }
        }
        return total;
      };

      const computeSpan = (
        nodeIdx: number,
        candPos: number,
        curLen: number,
        upLen: number,
        downLen: number
      ) => {
        const normSelf = curLen <= 1 ? 0.5 : candPos / (curLen - 1);
        const upDenom = Math.max(1, upLen - 1);
        const downDenom = Math.max(1, downLen - 1);
        let penalty = 0;
        for (const ref of upRefs[nodeIdx]!) {
          const normNbr =
            upLen <= 1 ? 0.5 : ((posInLayer[ref.neighborIdx] ?? 0) + ref.neighborPortNorm) / upDenom;
          penalty += Math.abs(normSelf - normNbr);
        }
        for (const ref of downRefs[nodeIdx]!) {
          const normNbr =
            downLen <= 1 ? 0.5 : ((posInLayer[ref.neighborIdx] ?? 0) + ref.neighborPortNorm) / downDenom;
          penalty += Math.abs(normSelf - normNbr);
        }
        return penalty;
      };

      const refineBary = (layerIdx: number, refs: readonly (readonly RefPortEdge[])[], adjLen: number) => {
        const row = rows[layerIdx]!;
        const curLen = row.length;
        if (curLen <= 1) return false;
        let outOfOrder = false;
        let prevVal = Number.NEGATIVE_INFINITY;
        const scale = adjLen > 1 && curLen > 1 ? (adjLen - 1) / (curLen - 1) : 1;
        for (const idx of row) {
          const list = refs[idx]!;
          const val =
            list.length > 0
              ? list.reduce(
                  (acc, r) => acc + (posInLayer[r.neighborIdx] ?? 0) + r.neighborPortNorm - r.selfPortNorm,
                  0
                ) / list.length
              : (posInLayer[idx] ?? 0) * scale;
          bary[idx] = val;
          if (val < prevVal - 1e-6) outOfOrder = true;
          else if (val > prevVal) prevVal = val;
        }
        let changed = false;
        if (outOfOrder) {
          row.sort((a, b) => {
            const diff = (bary[a] ?? 0) - (bary[b] ?? 0);
            return Math.abs(diff) > 1e-6 ? diff : (posInLayer[a] ?? 0) - (posInLayer[b] ?? 0);
          });
          for (const [r, idx] of row.entries()) {
            if (posInLayer[idx] !== r) {
              posInLayer[idx] = r;
              changed = true;
            }
          }
        }
        return changed;
      };

      const greedySwitch = (layerIdx: number) => {
        const row = rows[layerIdx]!;
        if (row.length <= 1) return false;
        let changed = false;
        let swapped = true;
        while (swapped) {
          swapped = false;
          for (let r = 0; r < row.length - 1; r += 1) {
            const a = row[r]!;
            const b = row[r + 1]!;
            const cur =
              referenceCountPair(upRefs[a]!, upRefs[b]!, posInLayer) +
              referenceCountPair(downRefs[a]!, downRefs[b]!, posInLayer);
            if (cur === 0) continue;
            const swp =
              referenceCountPair(upRefs[b]!, upRefs[a]!, posInLayer) +
              referenceCountPair(downRefs[b]!, downRefs[a]!, posInLayer);
            if (swp < cur) {
              row[r] = b;
              row[r + 1] = a;
              posInLayer[b] = r;
              posInLayer[a] = r + 1;
              swapped = true;
              changed = true;
            }
          }
        }
        return changed;
      };

      const sift = (layerIdx: number) => {
        const row = rows[layerIdx]!;
        const curLen = row.length;
        if (curLen <= 2) return;
        const upLen = layerIdx > 0 ? rows[layerIdx - 1]!.length : 0;
        const downLen = layerIdx < numLayers - 1 ? rows[layerIdx + 1]!.length : 0;
        const snapshot = row.slice();
        const buf = new Int32Array(curLen);
        for (const x of snapshot) {
          if (upRefs[x]!.length === 0 && downRefs[x]!.length === 0) continue;
          const origPos = posInLayer[x]!;
          row.splice(origPos, 1);
          let rel = 0;
          let origRel = 0;
          buf[0] = 0;
          for (let p = 0; p < curLen - 1; p += 1) {
            const y = row[p]!;
            const xBy =
              referenceCountPair(upRefs[x]!, upRefs[y]!, posInLayer) +
              referenceCountPair(downRefs[x]!, downRefs[y]!, posInLayer);
            const yBx =
              referenceCountPair(upRefs[y]!, upRefs[x]!, posInLayer) +
              referenceCountPair(downRefs[y]!, downRefs[x]!, posInLayer);
            rel += yBx - xBy;
            buf[p + 1] = rel;
            if (p + 1 === origPos) origRel = rel;
          }
          let bestPos = origPos;
          let bestCross = origRel;
          let bestSpan = computeSpan(x, origPos, curLen, upLen, downLen);
          for (let cand = 0; cand < curLen; cand += 1) {
            if (cand === origPos) continue;
            const cc = buf[cand]!;
            if (cc < bestCross) {
              bestCross = cc;
              bestSpan = computeSpan(x, cand, curLen, upLen, downLen);
              bestPos = cand;
            } else if (cc === bestCross) {
              const cs = computeSpan(x, cand, curLen, upLen, downLen);
              if (cs < bestSpan - 1e-4) {
                bestSpan = cs;
                bestPos = cand;
              }
            }
          }
          row.splice(bestPos, 0, x);
          if (bestPos !== origPos) {
            for (let r = Math.min(origPos, bestPos); r <= Math.max(origPos, bestPos); r += 1) {
              posInLayer[row[r]!] = r;
            }
          }
        }
      };

      let bestCrossings = countAll();
      let bestSnap = rows.map((r) => r.slice());
      const maybeRecord = () => {
        const cur = countAll();
        if (cur <= bestCrossings) {
          bestCrossings = cur;
          bestSnap = rows.map((r) => r.slice());
        }
      };
      for (let sweep = 0; sweep < 4; sweep += 1) {
        let changed = false;
        for (let l = 1; l < numLayers; l += 1) {
          if (refineBary(l, upRefs, rows[l - 1]!.length)) changed = true;
          if (greedySwitch(l)) changed = true;
        }
        maybeRecord();
        for (let l = numLayers - 2; l >= 0; l -= 1) {
          if (refineBary(l, downRefs, rows[l + 1]!.length)) changed = true;
          if (greedySwitch(l)) changed = true;
        }
        maybeRecord();
        if (!changed) break;
      }
      for (let l = 0; l < numLayers; l += 1) {
        rows[l] = bestSnap[l]!.slice();
        for (const [r, idx] of rows[l]!.entries()) posInLayer[idx] = r;
      }
      for (let l = 0; l < numLayers; l += 1) sift(l);
      for (let l = numLayers - 1; l >= 0; l -= 1) sift(l);

      return {
        ...graph,
        layers: rows.map((row) => row.map((idx) => allItems[idx]!)),
      };
    }

    function makeEdge(
      sourceId: string,
      targetId: string,
      sourceLayer: number,
      targetLayer: number,
      sourcePortNorm = 0,
      targetPortNorm = 0
    ) {
      return {
        sourceId,
        targetId,
        sourceLayer,
        targetLayer,
        sourcePortOffsetX: 10,
        targetPortOffsetX: 10,
        sourcePortNorm,
        targetPortNorm,
        isInnerSegment: false,
        isDirect: true,
      };
    }

    function assertMatchesReference(graph: LayeredGraph): void {
      const actual = minimizeLayeredCrossings(graph);
      const actualRepeat = minimizeLayeredCrossings(graph);
      const expected = referenceMinimize(graph);
      // Deterministic output with identical layer membership and <= reference crossing count
      expect(actual.layers.map((layer) => layer.map((item) => item.id))).toEqual(
        actualRepeat.layers.map((layer) => layer.map((item) => item.id))
      );
      expect(actual.layers.map((layer) => layer.map((item) => item.id).toSorted())).toEqual(
        expected.layers.map((layer) => layer.map((item) => item.id).toSorted())
      );
      expect(referenceCountGraphCrossings(actual)).toBeLessThanOrEqual(
        referenceCountGraphCrossings(expected)
      );
    }

    // 1. Empty intermediate layer + isolated nodes + dangling edges
    assertMatchesReference({
      layers: [
        [makeDummyLayerItem('a0', 0), makeDummyLayerItem('a1', 0), makeDummyLayerItem('a-iso', 0)],
        [],
        [makeDummyLayerItem('c0', 2), makeDummyLayerItem('c1', 2), makeDummyLayerItem('c2', 2)],
        [makeDummyLayerItem('d0', 3), makeDummyLayerItem('d1', 3), makeDummyLayerItem('d-iso', 3)],
      ],
      edges: [
        makeEdge('c0', 'd1', 2, 3, -0.1, 0.1),
        makeEdge('c1', 'd0', 2, 3, 0.1, -0.1),
        makeEdge('c2', 'd0', 2, 3, 0, 0),
        makeEdge('c0', 'missing-target', 2, 3),
        makeEdge('missing-source', 'd1', 2, 3),
      ],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    });

    // 2. Tied coordinates and near-ties within and just outside 1e-6 epsilon
    assertMatchesReference({
      layers: [
        [
          makeDummyLayerItem('u0', 0),
          makeDummyLayerItem('u1', 0),
          makeDummyLayerItem('u2', 0),
          makeDummyLayerItem('u3', 0),
          makeDummyLayerItem('u4', 0),
        ],
        [
          makeDummyLayerItem('v0', 1),
          makeDummyLayerItem('v1', 1),
          makeDummyLayerItem('v2', 1),
          makeDummyLayerItem('v3', 1),
        ],
        [makeDummyLayerItem('w0', 2), makeDummyLayerItem('w1', 2), makeDummyLayerItem('w2', 2)],
      ],
      edges: [
        makeEdge('u0', 'v1', 0, 1, 0, 5e-7),
        makeEdge('u0', 'v1', 0, 1, 0, 2e-6),
        makeEdge('u1', 'v1', 0, 1, 0, 0),
        makeEdge('u2', 'v1', 0, 1, 0, -5e-7),
        makeEdge('u3', 'v1', 0, 1, 0, -2e-6),
        makeEdge('u4', 'v0', 0, 1, 0, 0),
        makeEdge('u4', 'v3', 0, 1, 0, 0),
        makeEdge('v0', 'w2', 1, 2, 0, 4e-7),
        makeEdge('v1', 'w1', 1, 2, 0, 0),
        makeEdge('v2', 'w1', 1, 2, 0, -4e-7),
        makeEdge('v3', 'w0', 1, 2, 0, 0),
      ],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    });

    // 3. All edges targeting the exact same coordinate (uniqueLen === 1 branch)
    assertMatchesReference({
      layers: [
        [makeDummyLayerItem('s0', 0), makeDummyLayerItem('s1', 0), makeDummyLayerItem('s2', 0)],
        [makeDummyLayerItem('t0', 1)],
      ],
      edges: [
        makeEdge('s0', 't0', 0, 1, -0.2, 0),
        makeEdge('s1', 't0', 0, 1, 0, 0),
        makeEdge('s2', 't0', 0, 1, 0.2, 0),
      ],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    });

    // 4. Wide layers exceeding 64 items (72 / 80 / 72) with deterministic tangled edges
    const wideTop = Array.from({ length: 72 }, (_, i) => makeDummyLayerItem(`wt${i}`, 0));
    const wideMid = Array.from({ length: 80 }, (_, i) => makeDummyLayerItem(`wm${i}`, 1));
    const wideBot = Array.from({ length: 72 }, (_, i) => makeDummyLayerItem(`wb${i}`, 2));
    const wideEdges = [];
    let seed = 1337;
    const nextRand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed;
    };
    for (let i = 0; i < 72; i += 1) {
      if (i % 11 === 0) continue; // keep some isolated nodes
      const deg = 1 + (nextRand() % 3);
      for (let d = 0; d < deg; d += 1) {
        const tgt = nextRand() % 80;
        const pNorm = ((nextRand() % 5) - 2) * 0.1;
        wideEdges.push(makeEdge(`wt${i}`, `wm${tgt}`, 0, 1, pNorm, -pNorm));
      }
    }
    for (let i = 0; i < 80; i += 1) {
      if (i % 13 === 0) continue;
      const deg = 1 + (nextRand() % 2);
      for (let d = 0; d < deg; d += 1) {
        const tgt = nextRand() % 72;
        const pNorm = ((nextRand() % 5) - 2) * 0.1;
        wideEdges.push(makeEdge(`wm${i}`, `wb${tgt}`, 1, 2, pNorm, pNorm));
      }
    }
    assertMatchesReference({
      layers: [wideTop, wideMid, wideBot],
      edges: wideEdges,
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    });

    // 5. Multi-generation dummy chains built with buildLayeredGraphWithDummyChannels
    const g0a = {
      id: 'g0a',
      orderedMemberIds: ['p0a', 'p0b'],
      unionIds: ['u0a'],
    } as unknown as TreeFamilyUnit;
    const g0b = { id: 'g0b', orderedMemberIds: ['p0c'], unionIds: ['u0b'] } as unknown as TreeFamilyUnit;
    const g1a = { id: 'g1a', orderedMemberIds: ['p1a'], unionIds: ['u1a'] } as unknown as TreeFamilyUnit;
    const g1b = { id: 'g1b', orderedMemberIds: ['p1b'], unionIds: ['u1b'] } as unknown as TreeFamilyUnit;
    const g2a = { id: 'g2a', orderedMemberIds: ['p2a'], unionIds: [] } as unknown as TreeFamilyUnit;
    const g2b = { id: 'g2b', orderedMemberIds: ['p2b'], unionIds: [] } as unknown as TreeFamilyUnit;
    const g3a = { id: 'g3a', orderedMemberIds: ['p3a'], unionIds: [] } as unknown as TreeFamilyUnit;
    const g3b = { id: 'g3b', orderedMemberIds: ['p3b'], unionIds: [] } as unknown as TreeFamilyUnit;

    const multiUnions = [
      {
        id: 'u0a',
        primaryPartnerId: 'p0a',
        secondaryPartnerId: 'p0b',
        marriageOrder: 0,
        partnerIds: ['p0a', 'p0b'],
        visibleChildIds: ['p1b', 'p3b'],
        isDirect: true,
      },
      {
        id: 'u0b',
        primaryPartnerId: 'p0c',
        marriageOrder: 0,
        partnerIds: ['p0c'],
        visibleChildIds: ['p1a', 'p3a'],
        isDirect: true,
      },
      {
        id: 'u1a',
        primaryPartnerId: 'p1a',
        marriageOrder: 0,
        partnerIds: ['p1a'],
        visibleChildIds: ['p2b'],
        isDirect: false,
      },
      {
        id: 'u1b',
        primaryPartnerId: 'p1b',
        marriageOrder: 0,
        partnerIds: ['p1b'],
        visibleChildIds: ['p2a'],
        isDirect: false,
      },
    ];
    const multiModel: ArchivalTreeModel = {
      generations: [
        { units: [g0a, g0b] },
        { units: [g1a, g1b] },
        { units: [g2a, g2b] },
        { units: [g3a, g3b] },
      ],
      unions: multiUnions,
      directPersonIds: new Set(['p1a', 'p1b', 'p3a', 'p3b']),
      unionsById: new Map(multiUnions.map((u) => [u.id, u])),
    } as unknown as ArchivalTreeModel;

    const dummyGraph = buildLayeredGraphWithDummyChannels(multiModel, () => ({
      width: 220,
      memberOffsetX: 10,
    }));
    expect(dummyGraph.dummyChainsByEdgeKey.size).toBe(2);
    assertMatchesReference(dummyGraph);
  });

  it('bounds siftParentWithLeaves on 24-unit layers and handles wide >80-unit layers deterministically', () => {
    const makeEdge = (
      sourceId: string,
      targetId: string,
      sourceLayer: number,
      targetLayer: number,
      sourcePortNorm = 0,
      targetPortNorm = 0
    ) => ({
      sourceId,
      targetId,
      sourceLayer,
      targetLayer,
      sourcePortOffsetX: 10,
      targetPortOffsetX: 10,
      sourcePortNorm,
      targetPortNorm,
      isInnerSegment: false,
      isDirect: true,
    });

    // 24-unit layers with exclusive leaf children on layer 2 (exercises siftParentWithLeaves below 32-unit cap).
    const l0 = Array.from({ length: 24 }, (_, i) => makeDummyLayerItem(`p0_${i}`, 0));
    const l1 = Array.from({ length: 24 }, (_, i) => makeDummyLayerItem(`p1_${i}`, 1));
    const l2 = Array.from({ length: 24 }, (_, i) => makeDummyLayerItem(`p2_${i}`, 2));
    const edges24 = [];
    for (let i = 0; i < 24; i += 1) {
      const target1 = (i * 5 + 3) % 24;
      edges24.push(makeEdge(`p0_${i}`, `p1_${target1}`, 0, 1, 0, 0));
      if (i % 3 === 0) {
        edges24.push(makeEdge(`p0_${i}`, `p1_${(target1 + 7) % 24}`, 0, 1, 0.2, -0.2));
      }
      // Exclusive leaf child on layer 2 for each parent on layer 1 (reversed order to create crossings)
      edges24.push(makeEdge(`p1_${i}`, `p2_${23 - i}`, 1, 2, 0, 0));
    }
    const graph24: LayeredGraph = {
      layers: [l0, l1, l2],
      edges: edges24,
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };

    const t0 = performance.now();
    const min24a = minimizeLayeredCrossings(graph24);
    const elapsedMs = performance.now() - t0;
    const min24b = minimizeLayeredCrossings(graph24);

    expect(min24a.layers.map((l) => l.map((x) => x.id))).toEqual(
      min24b.layers.map((l) => l.map((x) => x.id))
    );
    expect(elapsedMs).toBeLessThan(200);

    // Wide >80-unit layer graph exercises bounded-window sifting without O(k^2) matrix explosion.
    const w0 = Array.from({ length: 84 }, (_, i) => makeDummyLayerItem(`w0_${i}`, 0));
    const w1 = Array.from({ length: 84 }, (_, i) => makeDummyLayerItem(`w1_${i}`, 1));
    const wEdges = [];
    for (let i = 0; i < 84; i += 1) {
      if (i % 15 === 0) continue; // include isolated nodes
      wEdges.push(makeEdge(`w0_${i}`, `w1_${(i + 5) % 84}`, 0, 1));
      if (i % 4 === 0) {
        wEdges.push(makeEdge(`w0_${i}`, `w1_${(83 - i) % 84}`, 0, 1, 0.1, -0.1));
      }
    }
    const wideGraph: LayeredGraph = {
      layers: [w0, w1],
      edges: wEdges,
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };
    const minWideA = minimizeLayeredCrossings(wideGraph);
    const minWideB = minimizeLayeredCrossings(wideGraph);
    expect(minWideA.layers.map((l) => l.map((x) => x.id))).toEqual(
      minWideB.layers.map((l) => l.map((x) => x.id))
    );
  });

  it('applies couple orientation flips and local polish without rebuilding the full graph', () => {
    const pLeft = {
      id: 'p_left',
      orderedMemberIds: ['p_left'],
      unionIds: ['u_left'],
    } as unknown as TreeFamilyUnit;
    const pRight = {
      id: 'p_right',
      orderedMemberIds: ['p_right'],
      unionIds: ['u_right'],
    } as unknown as TreeFamilyUnit;
    // Couple [c_right, c_left] is deliberately reversed relative to upper parents [p_left, p_right].
    const couple = {
      id: 'u_couple_unit',
      orderedMemberIds: ['c_right', 'c_left'],
      unionIds: ['u_couple'],
    } as unknown as TreeFamilyUnit;
    const child = {
      id: 'u_child_unit',
      orderedMemberIds: ['gc_1'],
      unionIds: [],
    } as unknown as TreeFamilyUnit;

    const unions = [
      {
        id: 'u_left',
        primaryPartnerId: 'p_left',
        marriageOrder: 0,
        partnerIds: ['p_left'],
        visibleChildIds: ['c_left'],
        isDirect: true,
      },
      {
        id: 'u_right',
        primaryPartnerId: 'p_right',
        marriageOrder: 0,
        partnerIds: ['p_right'],
        visibleChildIds: ['c_right'],
        isDirect: true,
      },
      {
        id: 'u_couple',
        primaryPartnerId: 'c_right',
        secondaryPartnerId: 'c_left',
        marriageOrder: 0,
        partnerIds: ['c_right', 'c_left'],
        visibleChildIds: ['gc_1'],
        isDirect: true,
      },
    ];
    const units = [pLeft, pRight, couple, child];
    const model: ArchivalTreeModel = {
      generations: [{ units: [pLeft, pRight] }, { units: [couple] }, { units: [child] }],
      unions,
      directPersonIds: new Set(['c_left', 'c_right', 'gc_1']),
      unionsById: new Map(unions.map((u) => [u.id, u])),
      unitsById: new Map(units.map((u) => [u.id, u])),
    } as unknown as ArchivalTreeModel;

    const footprint = (_m: ArchivalTreeModel, unit: TreeFamilyUnit) => ({
      width: unit.orderedMemberIds.length * 196,
      memberOffsetX: 0,
    });
    const raw = buildLayeredGraphWithDummyChannels(model, footprint);
    const oriented = orientCouplesTowardParents(model, raw);
    expect(oriented.flippedCount).toBe(1);
    expect(oriented.flippedUnitIds.has('u_couple_unit')).toBe(true);

    // Empty flip set returns exact input graph without work.
    expect(applyOrientedCouplesAndPolish(oriented.model, raw, new Set(), footprint)).toBe(raw);

    const polished = applyOrientedCouplesAndPolish(oriented.model, raw, oriented.flippedUnitIds, footprint);
    const polishedCouple = polished.layers[1]?.find((i) => i.id === 'u_couple_unit');
    expect(polishedCouple?.kind).toBe('unit');
    if (polishedCouple?.kind === 'unit') {
      expect(polishedCouple.unit.orderedMemberIds).toEqual(['c_left', 'c_right']);
    }
    const couplePort = polished.portsByUnitId.get('u_couple_unit')?.get('u_couple');
    expect(couplePort?.leftPartnerId).toBe('c_left');
    expect(couplePort?.rightPartnerId).toBe('c_right');
  });

  it('counts intra-node multi-port crossings accurately during joint parent-leaf sifting', () => {
    const makeEdge = (
      sourceId: string,
      targetId: string,
      sourceLayer: number,
      targetLayer: number,
      sourcePortNorm = 0,
      targetPortNorm = 0
    ) => ({
      sourceId,
      targetId,
      sourceLayer,
      targetLayer,
      sourcePortOffsetX: 10,
      targetPortOffsetX: 10,
      sourcePortNorm,
      targetPortNorm,
      isInnerSegment: false,
      isDirect: true,
    });

    // Multi-marriage parent p_multi on layer 1 has two ports (-0.3 and +0.3):
    // port -0.3 -> exclusive leaf c_excl, port +0.3 -> non-exclusive child c_branch (has grandchild gc).
    // With gp_left -> p_other_a -> c_other and gp_right -> p_other_b -> c_branch, placing c_excl
    // left of c_branch achieves zero crossings on band 1-2.
    const graph: LayeredGraph = {
      layers: [
        [makeDummyLayerItem('gp_left', 0), makeDummyLayerItem('gp_right', 0)],
        [
          makeDummyLayerItem('p_other_b', 1),
          makeDummyLayerItem('p_multi', 1),
          makeDummyLayerItem('p_other_a', 1),
        ],
        [
          makeDummyLayerItem('c_branch', 2),
          makeDummyLayerItem('c_other', 2),
          makeDummyLayerItem('c_excl', 2),
        ],
        [makeDummyLayerItem('gc_1', 3)],
      ],
      edges: [
        makeEdge('gp_left', 'p_other_a', 0, 1),
        makeEdge('gp_left', 'p_multi', 0, 1),
        makeEdge('gp_right', 'p_other_b', 0, 1),
        makeEdge('p_multi', 'c_excl', 1, 2, -0.3, 0),
        makeEdge('p_multi', 'c_branch', 1, 2, 0.3, 0),
        makeEdge('p_other_a', 'c_other', 1, 2, 0, 0),
        makeEdge('p_other_b', 'c_branch', 1, 2, 0, 0),
        makeEdge('c_branch', 'gc_1', 2, 3, 0, 0),
      ],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };

    const resA = minimizeLayeredCrossings(graph);
    const resB = minimizeLayeredCrossings(graph);
    expect(resA.layers.map((l) => l.map((i) => i.id))).toEqual(resB.layers.map((l) => l.map((i) => i.id)));
    // Verify p_multi's left port (-0.3 -> c_excl) lands left of its right port (+0.3 -> c_branch).
    const l2Ids = resA.layers[2]?.map((i) => i.id) ?? [];
    expect(l2Ids.indexOf('c_excl')).toBeLessThan(l2Ids.indexOf('c_branch'));
  });

  it('exits zero-crossing bands without Fenwick updates and reuses cached band counts on snapshot restore', () => {
    const makeEdge = (
      sourceId: string,
      targetId: string,
      sourceLayer: number,
      targetLayer: number,
      sourcePortNorm = 0,
      targetPortNorm = 0
    ) => ({
      sourceId,
      targetId,
      sourceLayer,
      targetLayer,
      sourcePortOffsetX: 10,
      targetPortOffsetX: 10,
      sourcePortNorm,
      targetPortNorm,
      isInnerSegment: false,
      isDirect: true,
    });

    // 1. Planar 3-layer graph with 0 crossings: must exit via monotonicity check with 0 Fenwick updates
    //    and count each of the 2 bands exactly once (no recount after applySnapshot).
    const planarGraph: LayeredGraph = {
      layers: [
        [makeDummyLayerItem('a0', 0), makeDummyLayerItem('a1', 0), makeDummyLayerItem('a2', 0)],
        [makeDummyLayerItem('b0', 1), makeDummyLayerItem('b1', 1), makeDummyLayerItem('b2', 1)],
        [makeDummyLayerItem('c0', 2), makeDummyLayerItem('c1', 2), makeDummyLayerItem('c2', 2)],
      ],
      edges: [
        makeEdge('a0', 'b0', 0, 1, 0, -0.2),
        makeEdge('a0', 'b0', 0, 1, 0, 0.2),
        makeEdge('a1', 'b1', 0, 1, 0, 0),
        makeEdge('a2', 'b2', 0, 1, 0, 0),
        makeEdge('b0', 'c0', 1, 2, 0, 0),
        makeEdge('b1', 'c1', 1, 2, 0, 0),
        makeEdge('b2', 'c2', 1, 2, 0, 0),
      ],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };

    const planarResult = minimizeLayeredCrossingsWithStats(planarGraph);
    expect(planarResult.stats.bandCountCalls).toBe(2);
    expect(planarResult.stats.zeroCrossingFastExits).toBe(2);
    expect(planarResult.stats.fenwickUpdates).toBe(0);
    expect(planarResult.stats.snapshotRestoresWithCache).toBeGreaterThanOrEqual(2);

    // 2. Irreducible K_{3,3} on band 0-1 + zero-crossing band 1-2:
    //    - Band 0-1 retains crossings, so runOptimizationFromCurrent restores bestSnapshot with cached
    //      band counts and enters siftLayerIncremental, which must hit hasBandCrossingsCacheHits > 0
    //      instead of recounting clean bands from scratch.
    //    - Band 1-2 has 0 crossings and exits via zeroCrossingFastExits.
    const mixedGraph: LayeredGraph = {
      layers: [
        [makeDummyLayerItem('u0', 0), makeDummyLayerItem('u1', 0), makeDummyLayerItem('u2', 0)],
        [makeDummyLayerItem('v0', 1), makeDummyLayerItem('v1', 1), makeDummyLayerItem('v2', 1)],
        [makeDummyLayerItem('w0', 2), makeDummyLayerItem('w1', 2), makeDummyLayerItem('w2', 2)],
      ],
      edges: [
        // Complete bipartite K_{3,3} between layers 0 and 1 (always >= 9 crossings)
        makeEdge('u0', 'v0', 0, 1),
        makeEdge('u0', 'v1', 0, 1),
        makeEdge('u0', 'v2', 0, 1),
        makeEdge('u1', 'v0', 0, 1),
        makeEdge('u1', 'v1', 0, 1),
        makeEdge('u1', 'v2', 0, 1),
        makeEdge('u2', 'v0', 0, 1),
        makeEdge('u2', 'v1', 0, 1),
        makeEdge('u2', 'v2', 0, 1),
        // Zero-crossing band between layers 1 and 2
        makeEdge('v0', 'w0', 1, 2),
        makeEdge('v1', 'w1', 1, 2),
        makeEdge('v2', 'w2', 1, 2),
      ],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };

    const mixedResult = minimizeLayeredCrossingsWithStats(mixedGraph);
    expect(mixedResult.stats.snapshotRestoresWithCache).toBeGreaterThan(0);
    expect(mixedResult.stats.hasBandCrossingsCacheHits).toBeGreaterThan(0);
    expect(mixedResult.stats.zeroCrossingFastExits).toBeGreaterThan(0);
    expect(mixedResult.stats.fenwickUpdates).toBeGreaterThan(0);

    // Must match minimizeLayeredCrossings identically.
    const plain = minimizeLayeredCrossings(mixedGraph);
    expect(mixedResult.graph.layers.map((l) => l.map((i) => i.id))).toEqual(
      plain.layers.map((l) => l.map((i) => i.id))
    );
  });

  it('handles intra-slot target port offsets with exact CROSSING_EPS tolerance and out-of-range fallback', () => {
    const makeEdge = (
      sourceId: string,
      targetId: string,
      sourceLayer: number,
      targetLayer: number,
      sourcePortNorm = 0,
      targetPortNorm = 0
    ) => ({
      sourceId,
      targetId,
      sourceLayer,
      targetLayer,
      sourcePortOffsetX: 10,
      targetPortOffsetX: 10,
      sourcePortNorm,
      targetPortNorm,
      isInnerSegment: false,
      isDirect: true,
    });

    // Multiple edges targeting the same node (t0) with straddling neighborPortNorm values,
    // including pairs within CROSSING_EPS (5e-7) and pairs strictly separated (> 1e-6).
    const intraSlotGraph: LayeredGraph = {
      layers: [
        [makeDummyLayerItem('s0', 0), makeDummyLayerItem('s1', 0), makeDummyLayerItem('s2', 0)],
        [makeDummyLayerItem('t0', 1), makeDummyLayerItem('t1', 1)],
      ],
      edges: [
        makeEdge('s0', 't0', 0, 1, -0.2, 0.3),
        makeEdge('s0', 't0', 0, 1, -0.2, -0.3),
        makeEdge('s0', 't0', 0, 1, 0.2, 0.0),
        makeEdge('s1', 't0', 0, 1, 0, 0.0 + 5e-7),
        makeEdge('s1', 't0', 0, 1, 0, -0.1),
        makeEdge('s2', 't0', 0, 1, 0, -0.3),
        makeEdge('s2', 't1', 0, 1, 0, 0),
        makeEdge('s0', 't1', 0, 1, 0.2, 0.2),
      ],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };

    const resIntra = minimizeLayeredCrossingsWithStats(intraSlotGraph);
    expect(resIntra.graph.layers[0]).toHaveLength(3);
    expect(resIntra.graph.layers[1]).toHaveLength(2);
    expect(resIntra.stats.fenwickUpdates).toBeGreaterThan(0);

    // Out-of-range targetPortNorm (|norm| >= 0.49) exercises the safe fallback path.
    const fallbackGraph: LayeredGraph = {
      layers: [
        [makeDummyLayerItem('p0', 0), makeDummyLayerItem('p1', 0)],
        [makeDummyLayerItem('q0', 1), makeDummyLayerItem('q1', 1)],
      ],
      edges: [makeEdge('p0', 'q0', 0, 1, 0, 0.8), makeEdge('p1', 'q1', 0, 1, 0, -0.8)],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };

    const resFallback = minimizeLayeredCrossingsWithStats(fallbackGraph);
    expect(resFallback.graph.layers[0]).toHaveLength(2);
    expect(resFallback.graph.layers[1]).toHaveLength(2);
  });

  it('filters crossing-free nodes, preserves full-layer sifting up to 24 items, and uses barycenter-anchored bounded-window sifting above 24', () => {
    const makeEdge = (
      sourceId: string,
      targetId: string,
      sourceLayer: number,
      targetLayer: number,
      sourcePortNorm = 0,
      targetPortNorm = 0
    ) => ({
      sourceId,
      targetId,
      sourceLayer,
      targetLayer,
      sourcePortOffsetX: 10,
      targetPortOffsetX: 10,
      sourcePortNorm,
      targetPortNorm,
      isInnerSegment: false,
      isDirect: true,
    });

    const countGraphCrossingsRef = (graph: LayeredGraph): number => {
      const posById = new Map<string, number>();
      for (const layer of graph.layers) {
        for (let r = 0; r < layer.length; r += 1) {
          posById.set(layer[r]!.id, r);
        }
      }
      let total = 0;
      for (let l = 0; l < graph.layers.length - 1; l += 1) {
        const bandEdges = graph.edges.filter((e) => e.sourceLayer === l && e.targetLayer === l + 1);
        for (let i = 0; i < bandEdges.length; i += 1) {
          const ea = bandEdges[i]!;
          const sa = (posById.get(ea.sourceId) ?? 0) + ea.sourcePortNorm;
          const ta = (posById.get(ea.targetId) ?? 0) + ea.targetPortNorm;
          for (let j = i + 1; j < bandEdges.length; j += 1) {
            const eb = bandEdges[j]!;
            const sb = (posById.get(eb.sourceId) ?? 0) + eb.sourcePortNorm;
            const tb = (posById.get(eb.targetId) ?? 0) + eb.targetPortNorm;
            if ((sa < sb - 1e-6 && ta > tb + 1e-6) || (sb < sa - 1e-6 && tb > ta + 1e-6)) {
              total += 1;
            }
          }
        }
      }
      return total;
    };

    // Helper: builds a 2-layer graph of width `k` with an irreducible K_{3,3} block on indices 0..2
    // and strictly monotonic crossing-free edges on indices 3..k-1.
    const buildMixedWidthGraph = (k: number): LayeredGraph => {
      const top = Array.from({ length: k }, (_, i) => makeDummyLayerItem(`t${k}_${i}`, 0));
      const bot = Array.from({ length: k }, (_, i) => makeDummyLayerItem(`b${k}_${i}`, 1));
      const edges = [];
      for (let a = 0; a < 3; a += 1) {
        for (let b = 0; b < 3; b += 1) {
          edges.push(makeEdge(`t${k}_${a}`, `b${k}_${b}`, 0, 1));
        }
      }
      for (let i = 3; i < k; i += 1) {
        edges.push(makeEdge(`t${k}_${i}`, `b${k}_${i}`, 0, 1));
      }
      return {
        layers: [top, bot],
        edges,
        dummyChainsByEdgeKey: new Map(),
        portsByUnitId: new Map(),
      };
    };

    // 1. Small layers (k = 24): use eager full-layer sifting while skipping crossing-free nodes.
    const g24 = buildMixedWidthGraph(24);
    const res24 = minimizeLayeredCrossingsWithStats(g24);
    const res24Repeat = minimizeLayeredCrossings(g24);
    expect(res24.graph.layers.map((l) => l.map((i) => i.id))).toEqual(
      res24Repeat.layers.map((l) => l.map((i) => i.id))
    );
    expect(res24.stats.siftFullMatrixCalls).toBeGreaterThan(0);
    expect(res24.stats.siftBoundedWindowCalls).toBe(0);
    expect(res24.stats.siftNodesSkippedCrossingFree).toBeGreaterThan(0);
    expect(countGraphCrossingsRef(res24.graph)).toBeLessThanOrEqual(countGraphCrossingsRef(g24));
    const top24Ids = res24.graph.layers[0]!.map((i) => i.id);
    for (let i = 3; i < 23; i += 1) {
      expect(top24Ids.indexOf(`t24_${i}`)).toBeLessThan(top24Ids.indexOf(`t24_${i + 1}`));
    }

    // 2. Medium and wide layers (k = 25, 40, 60, 80, 84 > 24): use barycenter-anchored
    //    bounded-window sifting, never allocating or populating the full quadratic delta matrix.
    for (const k of [25, 40, 60, 80, 84]) {
      const gk = buildMixedWidthGraph(k);
      const resK = minimizeLayeredCrossingsWithStats(gk);
      const resKRepeat = minimizeLayeredCrossings(gk);
      expect(resK.graph.layers.map((l) => l.map((i) => i.id))).toEqual(
        resKRepeat.layers.map((l) => l.map((i) => i.id))
      );
      expect(resK.stats.siftBoundedWindowCalls).toBeGreaterThan(0);
      expect(resK.stats.siftFullMatrixCalls).toBe(0);
      expect(resK.stats.siftNodesSkippedCrossingFree).toBeGreaterThan(0);
      expect(countGraphCrossingsRef(resK.graph)).toBeLessThanOrEqual(countGraphCrossingsRef(gk));
      // Crossing-free tail nodes must remain ordered without unnecessary sifting moves.
      const topIds = resK.graph.layers[0]!.map((i) => i.id);
      for (let i = 3; i < k - 1; i += 1) {
        expect(topIds.indexOf(`t${k}_${i}`)).toBeLessThan(topIds.indexOf(`t${k}_${i + 1}`));
      }
    }

    // 3. Mid-pass crossing introduction counterexample:
    //    Layer 0 [p0, p1], Layer 1 [v, u, w], Layer 2 [c0, c1], with edges
    //    p0->v, p1->u, 2x (v->c1), 2x (w->c0). Initially u has 0 crossings (unmarked);
    //    when v moves right past u to resolve its crossings against w, u gains a crossing
    //    mid-pass and must be dynamically marked so it moves to resolve all crossings to 0.
    //    Exercise across eager full-matrix (width 3), lazy full-matrix (width 30), and
    //    bounded-window (width 84, totalItems > 200 so no reverse sift).
    for (const padCount of [0, 27, 81]) {
      const l0 = [
        makeDummyLayerItem('p0', 0),
        makeDummyLayerItem('p1', 0),
        ...Array.from({ length: padCount }, (_, i) => makeDummyLayerItem(`pad0_${i}`, 0)),
      ];
      const l1 = [
        makeDummyLayerItem('v', 1),
        makeDummyLayerItem('u', 1),
        makeDummyLayerItem('w', 1),
        ...Array.from({ length: padCount }, (_, i) => makeDummyLayerItem(`pad1_${i}`, 1)),
      ];
      const l2 = [
        makeDummyLayerItem('c0', 2),
        makeDummyLayerItem('c1', 2),
        ...Array.from({ length: padCount }, (_, i) => makeDummyLayerItem(`pad2_${i}`, 2)),
      ];
      const edges = [
        makeEdge('p0', 'v', 0, 1),
        makeEdge('p1', 'u', 0, 1),
        makeEdge('v', 'c1', 1, 2, -0.1, -0.1),
        makeEdge('v', 'c1', 1, 2, 0.1, 0.1),
        makeEdge('w', 'c0', 1, 2, -0.1, -0.1),
        makeEdge('w', 'c0', 1, 2, 0.1, 0.1),
      ];
      for (let i = 0; i < padCount; i += 1) {
        edges.push(makeEdge(`pad0_${i}`, `pad1_${i}`, 0, 1));
        edges.push(makeEdge(`pad1_${i}`, `pad2_${i}`, 1, 2));
      }
      const res = minimizeLayeredCrossings({
        layers: [l0, l1, l2],
        edges,
        dummyChainsByEdgeKey: new Map(),
        portsByUnitId: new Map(),
      });
      expect(countGraphCrossingsRef(res)).toBe(0);
    }

    // 4. Long-range (>8-slot) relocation parity on a 40-wide layer (25..80 range):
    //    node at slot 0 connects to bottom slot 39 while slots 1..38 are monotonic.
    //    Barycenter-anchored bounded-window sifting resolves all crossings to 0 without full-matrix work.
    const longTop = Array.from({ length: 40 }, (_, i) => makeDummyLayerItem(`lt_${i}`, 0));
    const longBot = Array.from({ length: 40 }, (_, i) => makeDummyLayerItem(`lb_${i}`, 1));
    const longEdges = [
      makeEdge('lt_0', 'lb_39', 0, 1),
      makeEdge('lt_39', 'lb_0', 0, 1),
      ...Array.from({ length: 38 }, (_, i) => makeEdge(`lt_${i + 1}`, `lb_${i + 1}`, 0, 1)),
    ];
    const longRes = minimizeLayeredCrossingsWithStats({
      layers: [longTop, longBot],
      edges: longEdges,
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    });
    expect(longRes.stats.siftFullMatrixCalls).toBe(0);
    expect(countGraphCrossingsRef(longRes.graph)).toBe(0);
  });

  it('uses winner-only restart sifting and bounded-window sifting on 300- and 600-person synthetic archives with deterministic crossing parity', () => {
    const branches = ['alder', 'mercer', 'bramwell', 'vance', 'hale', 'linden'] as const;
    const padNum = (n: number, w: number) => String(n).padStart(w, '0');
    const buildSyntheticArchive = (perGen: number): { people: Person[]; kinship: KinshipEdge[] } => {
      const people: Person[] = [];
      const kinship: KinshipEdge[] = [];
      const genBuckets: Person[][] = Array.from({ length: 10 }, () => []);
      let counter = 0;
      for (let gen = 0; gen < 10; gen += 1) {
        const baseBirthYear = 1735 + gen * 25;
        for (let idx = 0; idx < perGen; idx += 1) {
          counter += 1;
          const id = `per_bench_${padNum(counter, 4)}`;
          const branch = branches[idx % branches.length]!;
          const birthYear = baseBirthYear + (idx % 9);
          const isLiving = gen === 9;
          const person: Person = {
            id,
            slug: `person-${counter}`,
            full_name: `Person ${counter} ${branch}`,
            given_name: `Person ${counter}`,
            surname: branch,
            alt_names: [],
            sex: idx % 2 === 0 ? 'M' : 'F',
            is_living: isLiving,
            lineage_group:
              gen === 8 && idx === 0
                ? 'pivot_ancestor'
                : idx < 12
                  ? 'direct_ancestor'
                  : idx % 4 === 0
                    ? 'spouse_in_law'
                    : 'collateral',
            branch,
            birth_edtf: String(birthYear),
            death_edtf: isLiving ? '' : String(birthYear + 65),
            birth_year: birthYear,
            death_year: isLiving
              ? null
              : gen > 0 && idx >= Math.floor(perGen * 0.4) * 2
                ? birthYear + 5
                : birthYear + 65,
            event_count: 0,
            primary_place_id: null,
            portrait_url: null,
            has_primary_source: true,
          };
          people.push(person);
          genBuckets[gen]!.push(person);
        }
      }
      const pairs = Math.floor(perGen * 0.4);
      for (let gen = 0; gen < 10; gen += 1) {
        const members = genBuckets[gen]!;
        for (let pair = 0; pair < pairs; pair += 1) {
          const a = members[pair * 2];
          const b = members[pair * 2 + 1];
          if (a && b) {
            kinship.push({
              from: a.id,
              to: b.id,
              relation: 'spouse',
              family_xref: `@F_${gen}_${pair}@`,
            });
          }
        }
        if (gen > 0) {
          const prev = genBuckets[gen - 1]!;
          for (let idx = 0; idx < members.length; idx += 1) {
            const child = members[idx]!;
            const coupleIdx = idx % pairs;
            const father = prev[coupleIdx * 2];
            const mother = prev[coupleIdx * 2 + 1];
            if (father) {
              kinship.push({
                from: father.id,
                to: child.id,
                relation: 'parent',
                family_xref: `@F_${gen - 1}_${coupleIdx}@`,
              });
            }
            if (mother && idx % 6 !== 5) {
              kinship.push({
                from: mother.id,
                to: child.id,
                relation: 'parent',
                family_xref: `@F_${gen - 1}_${coupleIdx}@`,
              });
            }
          }
        }
      }
      return { people, kinship };
    };

    const countGraphCrossingsRef = (graph: LayeredGraph): number => {
      const posById = new Map<string, number>();
      for (const layer of graph.layers) {
        for (let r = 0; r < layer.length; r += 1) {
          posById.set(layer[r]!.id, r);
        }
      }
      let total = 0;
      for (let l = 0; l < graph.layers.length - 1; l += 1) {
        const bandEdges = graph.edges.filter((e) => e.sourceLayer === l && e.targetLayer === l + 1);
        for (let i = 0; i < bandEdges.length; i += 1) {
          const ea = bandEdges[i]!;
          const sa = (posById.get(ea.sourceId) ?? 0) + ea.sourcePortNorm;
          const ta = (posById.get(ea.targetId) ?? 0) + ea.targetPortNorm;
          for (let j = i + 1; j < bandEdges.length; j += 1) {
            const eb = bandEdges[j]!;
            const sb = (posById.get(eb.sourceId) ?? 0) + eb.sourcePortNorm;
            const tb = (posById.get(eb.targetId) ?? 0) + eb.targetPortNorm;
            if ((sa < sb - 1e-6 && ta > tb + 1e-6) || (sb < sa - 1e-6 && tb > ta + 1e-6)) {
              total += 1;
            }
          }
        }
      }
      return total;
    };

    const footprint = (_m: ArchivalTreeModel, unit: TreeFamilyUnit) => ({
      width: unit.orderedMemberIds.length * 196,
      memberOffsetX: 0,
    });

    // 1. 300-person archive (132 items, <= 200 so forward + reverse sift on winner only: <= 20 calls).
    const arch300 = buildSyntheticArchive(30);
    const model300 = buildArchivalTreeModel({
      people: arch300.people,
      kinship: arch300.kinship,
      branchFilter: 'all',
      mode: 'full',
      expandedUnionIds: new Set(),
    });
    const raw300 = buildLayeredGraphWithDummyChannels(model300, footprint);
    const res300 = minimizeLayeredCrossingsWithStats(raw300);
    expect(res300.stats.siftFullMatrixCalls + res300.stats.siftBoundedWindowCalls).toBeLessThanOrEqual(
      raw300.layers.length * 2
    );
    expect(res300.stats.siftBoundedWindowCalls).toBe(0);

    // 2. 600-person archive (264 items, > 200 so forward sift on winner only: <= 10 calls;
    //    layers of width 36 use bounded-window sifting, layers of width 24 use eager full-matrix).
    const arch600 = buildSyntheticArchive(60);
    const model600 = buildArchivalTreeModel({
      people: arch600.people,
      kinship: arch600.kinship,
      branchFilter: 'all',
      mode: 'full',
      expandedUnionIds: new Set(),
    });
    const raw600 = buildLayeredGraphWithDummyChannels(model600, footprint);
    const res600A = minimizeLayeredCrossingsWithStats(raw600);
    const res600B = minimizeLayeredCrossings(raw600);
    expect(res600A.graph.layers.map((l) => l.map((i) => i.id))).toEqual(
      res600B.layers.map((l) => l.map((i) => i.id))
    );
    const wideLayerCount = raw600.layers.filter((l) => l.length > 24).length;
    expect(wideLayerCount).toBeGreaterThan(0);
    expect(res600A.stats.siftBoundedWindowCalls).toBe(wideLayerCount);
    expect(res600A.stats.siftFullMatrixCalls).toBeLessThanOrEqual(raw600.layers.length - wideLayerCount);
    expect(countGraphCrossingsRef(res600A.graph)).toBeLessThanOrEqual(1123);

    const oriented600 = orientCouplesTowardParents(model600, res600A.graph);
    const polished600 =
      oriented600.flippedCount > 0
        ? applyOrientedCouplesAndPolish(
            oriented600.model,
            res600A.graph,
            oriented600.flippedUnitIds,
            footprint
          )
        : res600A.graph;
    expect(countGraphCrossingsRef(polished600)).toBeLessThanOrEqual(1060);

    // 3. Exact determinism across repeated computeArchivalDiagramLayout runs.
    const layoutA = computeArchivalDiagramLayout(model600);
    const layoutB = computeArchivalDiagramLayout(model600);
    expect(layoutA.nodes.map((n) => [n.person.id, n.x, n.y])).toEqual(
      layoutB.nodes.map((n) => [n.person.id, n.x, n.y])
    );
  });

  it('polishes only affected layers locally across boundary layers, empty neighbors, and small vs large graphs', () => {
    const footprint = (_m: ArchivalTreeModel, unit: TreeFamilyUnit) => ({
      width: unit.orderedMemberIds.length * 196,
      memberOffsetX: 0,
    });

    // 1. Large graph (totalItems = 150 > 120): 6 layers x 25 units, flip couple on layer 2.
    //    Unaffected layers (0, 4, 5) must preserve exact order and membership.
    const largeGens: { units: TreeFamilyUnit[] }[] = [];
    const largeUnions: Array<{
      id: string;
      primaryPartnerId: string;
      secondaryPartnerId?: string;
      marriageOrder: number;
      partnerIds: string[];
      visibleChildIds: string[];
      isDirect: boolean;
    }> = [];
    const largeUnitsById = new Map<string, TreeFamilyUnit>();

    for (let g = 0; g < 6; g += 1) {
      const units: TreeFamilyUnit[] = [];
      for (let i = 0; i < 25; i += 1) {
        const id = `lu_${g}_${i}`;
        const isCouple = g === 2 && i === 0;
        const members = isCouple ? ['lc_right', 'lc_left'] : [`lp_${g}_${i}`];
        const unionId = `lun_${g}_${i}`;
        const unit = {
          id,
          orderedMemberIds: members,
          unionIds: g < 5 ? [unionId] : [],
        } as unknown as TreeFamilyUnit;
        units.push(unit);
        largeUnitsById.set(id, unit);
        if (g < 5) {
          const children =
            g === 1 && i === 0
              ? ['lc_left']
              : g === 1 && i === 1
                ? ['lc_right']
                : g === 1 && i === 2
                  ? ['lp_2_2']
                  : [`lp_${g + 1}_${i}`];
          largeUnions.push({
            id: unionId,
            primaryPartnerId: members[0]!,
            ...(members[1] ? { secondaryPartnerId: members[1] } : {}),
            marriageOrder: 0,
            partnerIds: members,
            visibleChildIds: children,
            isDirect: true,
          });
        }
      }
      largeGens.push({ units });
    }
    const largeModel = {
      generations: largeGens,
      unions: largeUnions,
      directPersonIds: new Set<string>(),
      unionsById: new Map(largeUnions.map((u) => [u.id, u])),
      unitsById: largeUnitsById,
    } as unknown as ArchivalTreeModel;

    const largeRaw = buildLayeredGraphWithDummyChannels(largeModel, footprint);
    const largeOriented = orientCouplesTowardParents(largeModel, largeRaw);
    expect(largeOriented.flippedCount).toBe(1);
    const largePolishedA = applyOrientedCouplesAndPolish(
      largeOriented.model,
      largeRaw,
      largeOriented.flippedUnitIds,
      footprint
    );
    const largePolishedB = applyOrientedCouplesAndPolish(
      largeOriented.model,
      largeRaw,
      largeOriented.flippedUnitIds,
      footprint
    );
    expect(largePolishedA.layers.map((l) => l.map((i) => i.id))).toEqual(
      largePolishedB.layers.map((l) => l.map((i) => i.id))
    );
    // Unaffected layers 0, 4, 5 must keep exact original item IDs in exact order.
    for (const unaffectedIdx of [0, 4, 5]) {
      expect(largePolishedA.layers[unaffectedIdx]!.map((i) => i.id)).toEqual(
        largeRaw.layers[unaffectedIdx]!.map((i) => i.id)
      );
    }
    const flippedCouple = largePolishedA.layers[2]!.find((i) => i.id === 'lu_2_0');
    expect(flippedCouple?.kind).toBe('unit');
    if (flippedCouple?.kind === 'unit') {
      expect(flippedCouple.unit.orderedMemberIds).toEqual(['lc_left', 'lc_right']);
    }

    // 2. Small graph (totalItems <= 120) with boundary affected layer (numLayers - 1) and an empty neighbor layer.
    const pA = { id: 'bp_a', orderedMemberIds: ['bp_a'], unionIds: ['bu_a'] } as unknown as TreeFamilyUnit;
    const pB = { id: 'bp_b', orderedMemberIds: ['bp_b'], unionIds: ['bu_b'] } as unknown as TreeFamilyUnit;
    const botCouple = {
      id: 'b_couple',
      orderedMemberIds: ['bc_right', 'bc_left'],
      unionIds: [],
    } as unknown as TreeFamilyUnit;
    const botOther = {
      id: 'b_other',
      orderedMemberIds: ['bo_1'],
      unionIds: [],
    } as unknown as TreeFamilyUnit;
    const smallUnions = [
      {
        id: 'bu_a',
        primaryPartnerId: 'bp_a',
        marriageOrder: 0,
        partnerIds: ['bp_a'],
        visibleChildIds: ['bc_left', 'bo_1'],
        isDirect: true,
      },
      {
        id: 'bu_b',
        primaryPartnerId: 'bp_b',
        marriageOrder: 0,
        partnerIds: ['bp_b'],
        visibleChildIds: ['bc_right'],
        isDirect: true,
      },
    ];
    const smallModel = {
      generations: [{ units: [] }, { units: [pA, pB] }, { units: [botOther, botCouple] }],
      unions: smallUnions,
      directPersonIds: new Set(['bc_left', 'bc_right']),
      unionsById: new Map(smallUnions.map((u) => [u.id, u])),
      unitsById: new Map([pA, pB, botCouple, botOther].map((u) => [u.id, u])),
    } as unknown as ArchivalTreeModel;

    const smallRaw = buildLayeredGraphWithDummyChannels(smallModel, footprint);
    const smallOriented = orientCouplesTowardParents(smallModel, smallRaw);
    expect(smallOriented.flippedCount).toBe(1);
    const smallPolished = applyOrientedCouplesAndPolish(
      smallOriented.model,
      smallRaw,
      smallOriented.flippedUnitIds,
      footprint
    );
    expect(smallPolished.layers[0]).toHaveLength(0);
    expect(smallPolished.layers[2]!.map((i) => i.id).toSorted()).toEqual(['b_couple', 'b_other']);
  });
});
