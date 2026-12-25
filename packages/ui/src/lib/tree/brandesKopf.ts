import {
  DUMMY_TO_DUMMY_GAP,
  DUMMY_TO_UNIT_GAP,
  type LayeredGraph,
  type LayerItem,
} from './layeredChannels.js';
import { ARCHIVAL_UNIT_GAP } from './types.js';

export function minItemSeparation(left: LayerItem, right: LayerItem): number {
  if (left.kind === 'dummy' && right.kind === 'dummy') {
    return DUMMY_TO_DUMMY_GAP;
  }
  if (left.kind === 'dummy' || right.kind === 'dummy') {
    return DUMMY_TO_UNIT_GAP;
  }
  return ARCHIVAL_UNIT_GAP;
}

interface IndexedNeighbor {
  readonly neighborIdx: number;
  readonly selfPortX: number;
  readonly neighborPortX: number;
  readonly isInnerSegment: boolean;
  readonly edgeIdx: number;
}

interface PreparedPassGraph {
  readonly layers: readonly (readonly number[])[];
  readonly items: readonly LayerItem[];
  readonly posInLayer: Int32Array;
  readonly layerLenOfItem: Int32Array;
  readonly upperNeighbors: readonly (readonly IndexedNeighbor[])[];
  readonly lowerNeighbors: readonly (readonly IndexedNeighbor[])[];
  readonly conflictedEdges: Uint8Array;
}

interface BKScratch {
  readonly root: Int32Array;
  readonly align: Int32Array;
  readonly delta: Float64Array;
  readonly rootToBlockIdx: Int32Array;
  readonly blockMinDelta: Float64Array;
  readonly inDegree: Int32Array;
  readonly topo: Int32Array;
  readonly queue: Int32Array;
  readonly bx: Float64Array;
  readonly sink: Int32Array;
  readonly edgeHead: Int32Array;
  readonly edgeTail: Int32Array;
  readonly edgeNext: Int32Array;
  readonly edgeTo: Int32Array;
  readonly edgeWeight: Float64Array;
  readonly classOrder: Int32Array;
  readonly classHead: Int32Array;
  readonly classTail: Int32Array;
  readonly classNext: Int32Array;
}

function createBKScratch(total: number): BKScratch {
  return {
    root: new Int32Array(total),
    align: new Int32Array(total),
    delta: new Float64Array(total),
    rootToBlockIdx: new Int32Array(total),
    blockMinDelta: new Float64Array(total),
    inDegree: new Int32Array(total),
    topo: new Int32Array(total),
    queue: new Int32Array(total),
    bx: new Float64Array(total),
    sink: new Int32Array(total),
    edgeHead: new Int32Array(total),
    edgeTail: new Int32Array(total),
    edgeNext: new Int32Array(total),
    edgeTo: new Int32Array(total),
    edgeWeight: new Float64Array(total),
    classOrder: new Int32Array(total),
    classHead: new Int32Array(total),
    classTail: new Int32Array(total),
    classNext: new Int32Array(total),
  };
}

function buildPreparedPassGraph(graph: LayeredGraph): PreparedPassGraph {
  const numLayers = graph.layers.length;
  let total = 0;
  for (const layer of graph.layers) {
    total += layer.length;
  }

  const items: LayerItem[] = [];
  const idToIdx = new Map<string, number>();
  const layers: number[][] = [];
  const posInLayer = new Int32Array(total);
  const layerLenOfItem = new Int32Array(total);

  let cursor = 0;
  for (const srcLayer of graph.layers) {
    const len = srcLayer.length;
    const row: number[] = [];
    for (let r = 0; r < len; r += 1) {
      const item = srcLayer[r];
      if (!item) continue;
      items.push(item);
      idToIdx.set(item.id, cursor);
      row.push(cursor);
      posInLayer[cursor] = r;
      layerLenOfItem[cursor] = len;
      cursor += 1;
    }
    layers.push(row);
  }

  const upperNeighbors: IndexedNeighbor[][] = Array.from({ length: total }, () => []);
  const lowerNeighbors: IndexedNeighbor[][] = Array.from({ length: total }, () => []);

  for (const [e, edge] of graph.edges.entries()) {
    const srcIdx = idToIdx.get(edge.sourceId);
    const tgtIdx = idToIdx.get(edge.targetId);
    if (srcIdx === undefined || tgtIdx === undefined) {
      continue;
    }
    const srcItem = items[srcIdx];
    const tgtItem = items[tgtIdx];
    if (!srcItem || !tgtItem) {
      continue;
    }
    const srcPortX = Number.isFinite(edge.sourcePortOffsetX) ? edge.sourcePortOffsetX : srcItem.width / 2;
    const tgtPortX = Number.isFinite(edge.targetPortOffsetX) ? edge.targetPortOffsetX : tgtItem.width / 2;

    lowerNeighbors[srcIdx]?.push({
      neighborIdx: tgtIdx,
      selfPortX: srcPortX,
      neighborPortX: tgtPortX,
      isInnerSegment: edge.isInnerSegment,
      edgeIdx: e,
    });
    upperNeighbors[tgtIdx]?.push({
      neighborIdx: srcIdx,
      selfPortX: tgtPortX,
      neighborPortX: srcPortX,
      isInnerSegment: edge.isInnerSegment,
      edgeIdx: e,
    });
  }

  const byNeighborOrder = (a: IndexedNeighbor, b: IndexedNeighbor): number => {
    const posDiff = (posInLayer[a.neighborIdx] ?? 0) - (posInLayer[b.neighborIdx] ?? 0);
    if (posDiff !== 0) {
      return posDiff;
    }
    return a.neighborPortX - b.neighborPortX;
  };
  for (let i = 0; i < total; i += 1) {
    const ups = upperNeighbors[i];
    if (ups && ups.length > 1) {
      ups.sort(byNeighborOrder);
    }
    const downs = lowerNeighbors[i];
    if (downs && downs.length > 1) {
      downs.sort(byNeighborOrder);
    }
  }

  // Brandes-Kopf Algorithm 1: mark Type-1 conflicts (non-inner edge crossing an inner dummy segment).
  const conflictedEdges = new Uint8Array(graph.edges.length);
  for (let l = 1; l < numLayers - 1; l += 1) {
    const lowerRow = layers[l + 1];
    const upperLen = layers[l]?.length ?? 0;
    if (!lowerRow || lowerRow.length === 0 || upperLen === 0) {
      continue;
    }
    let k0 = 0;
    let scanStart = 0;
    for (let l1 = 0; l1 < lowerRow.length; l1 += 1) {
      const v = lowerRow[l1];
      if (v === undefined) continue;
      const ups = upperNeighbors[v] ?? [];
      let innerUpperPos = -1;
      for (const ref of ups) {
        if (ref.isInnerSegment) {
          innerUpperPos = posInLayer[ref.neighborIdx] ?? -1;
          break;
        }
      }
      if (l1 === lowerRow.length - 1 || innerUpperPos >= 0) {
        const k1 = innerUpperPos >= 0 ? innerUpperPos : upperLen - 1;
        while (scanStart <= l1) {
          const w = lowerRow[scanStart];
          const wUps = w !== undefined ? (upperNeighbors[w] ?? []) : [];
          for (const ref of wUps) {
            if (ref.isInnerSegment) {
              continue;
            }
            const uPos = posInLayer[ref.neighborIdx] ?? 0;
            if (uPos < k0 || uPos > k1) {
              conflictedEdges[ref.edgeIdx] = 1;
            }
          }
          scanStart += 1;
        }
        k0 = k1;
      }
    }
  }

  return {
    layers,
    items,
    posInLayer,
    layerLenOfItem,
    upperNeighbors,
    lowerNeighbors,
    conflictedEdges,
  };
}

/**
 * Returns the m-th neighbor under mirrored horizontal ordering without allocating a second sorted
 * neighbor array. Reverses distinct (neighborIdx, neighborPortX) groups while preserving ascending
 * edgeIdx order within identical-key multi-edge ties (matching JS stable sort on mirrored keys).
 */
function getMirroredNeighbor(nbrs: readonly IndexedNeighbor[], m: number): IndexedNeighbor | undefined {
  const revIdx = nbrs.length - 1 - m;
  const target = nbrs[revIdx];
  if (!target) {
    return undefined;
  }
  let runStart = revIdx;
  while (runStart > 0) {
    const prev = nbrs[runStart - 1];
    if (!prev || prev.neighborIdx !== target.neighborIdx || prev.neighborPortX !== target.neighborPortX) {
      break;
    }
    runStart -= 1;
  }
  let runEnd = revIdx;
  while (runEnd + 1 < nbrs.length) {
    const next = nbrs[runEnd + 1];
    if (!next || next.neighborIdx !== target.neighborIdx || next.neighborPortX !== target.neighborPortX) {
      break;
    }
    runEnd += 1;
  }
  return nbrs[runStart + (runEnd - revIdx)];
}

function runVerticalAlignmentAndCompaction(
  prepared: PreparedPassGraph,
  verticalDir: 'up' | 'down',
  mirrorHorizontal: boolean,
  scratch: BKScratch,
  outCoords: Float64Array
): void {
  const { layers, items, posInLayer, layerLenOfItem, upperNeighbors, lowerNeighbors, conflictedEdges } =
    prepared;
  const total = items.length;
  const numLayers = layers.length;

  const {
    root,
    align,
    delta,
    rootToBlockIdx,
    blockMinDelta,
    inDegree,
    topo,
    queue,
    bx,
    sink,
    edgeHead,
    edgeTail,
    edgeNext,
    edgeTo,
    edgeWeight,
    classOrder,
    classHead,
    classTail,
    classNext,
  } = scratch;

  for (let i = 0; i < total; i += 1) {
    root[i] = i;
    align[i] = i;
    delta[i] = 0;
  }

  // Brandes-Kopf Algorithm 2: monotonic port-aware vertical alignment.
  const neighborsOf = verticalDir === 'up' ? upperNeighbors : lowerNeighbors;
  const startLayer = verticalDir === 'up' ? 1 : numLayers - 2;
  const endLayer = verticalDir === 'up' ? numLayers : -1;
  const layerStep = verticalDir === 'up' ? 1 : -1;

  for (let l = startLayer; l !== endLayer; l += layerStep) {
    const row = layers[l];
    if (!row) continue;
    const rowLen = row.length;
    let lastAlignedPos = -1;
    const rStart = mirrorHorizontal ? rowLen - 1 : 0;
    const rEnd = mirrorHorizontal ? -1 : rowLen;
    const rStep = mirrorHorizontal ? -1 : 1;

    for (let r = rStart; r !== rEnd; r += rStep) {
      const v = row[r] as number;
      const nbrs = neighborsOf[v] ?? [];
      const deg = nbrs.length;
      if (deg === 0) {
        continue;
      }
      const m1 = Math.floor((deg - 1) / 2);
      const m2 = Math.ceil((deg - 1) / 2);
      for (let m = m1; m <= m2; m += 1) {
        if (align[v] !== v) {
          break;
        }
        const ref = mirrorHorizontal ? getMirroredNeighbor(nbrs, m) : nbrs[m];
        if (!ref || conflictedEdges[ref.edgeIdx] === 1) {
          continue;
        }
        const u = ref.neighborIdx;
        const uPos = mirrorHorizontal
          ? (layerLenOfItem[u] as number) - 1 - (posInLayer[u] as number)
          : (posInLayer[u] as number);
        if (lastAlignedPos < uPos) {
          const rootU = root[u] as number;
          align[u] = v;
          root[v] = rootU;
          align[v] = rootU;
          const portDelta = mirrorHorizontal
            ? (items[u]?.width ?? 0) - ref.neighborPortX - ((items[v]?.width ?? 0) - ref.selfPortX)
            : ref.neighborPortX - ref.selfPortX;
          delta[v] = (delta[u] as number) + portDelta;
          lastAlignedPos = uPos;
        }
      }
    }
  }

  // Brandes-Kopf Algorithm 3 (ELK BKCompactor variant): acyclic block-DAG longest-path + sink-class compaction.
  rootToBlockIdx.fill(-1, 0, total);
  let blockCount = 0;
  for (let l = 0; l < numLayers; l += 1) {
    const row = layers[l];
    if (!row) continue;
    const rowLen = row.length;
    const rStart = mirrorHorizontal ? rowLen - 1 : 0;
    const rEnd = mirrorHorizontal ? -1 : rowLen;
    const rStep = mirrorHorizontal ? -1 : 1;
    for (let r = rStart; r !== rEnd; r += rStep) {
      const i = row[r] as number;
      const br = root[i] as number;
      let bIdx = rootToBlockIdx[br] as number;
      if (bIdx === -1) {
        bIdx = blockCount;
        blockCount += 1;
        rootToBlockIdx[br] = bIdx;
        blockMinDelta[bIdx] = 0;
      }
      const d = delta[i] as number;
      if (d < (blockMinDelta[bIdx] as number)) {
        blockMinDelta[bIdx] = d;
      }
    }
  }

  // Build weighted block DAG edges: predBlock -> curBlock with weight reqDiff.
  edgeHead.fill(-1, 0, blockCount);
  inDegree.fill(0, 0, blockCount);
  let edgeCount = 0;

  for (let l = 0; l < numLayers; l += 1) {
    const row = layers[l];
    if (!row || row.length <= 1) continue;
    const rowLen = row.length;
    if (mirrorHorizontal) {
      for (let r = rowLen - 2; r >= 0; r -= 1) {
        const pred = row[r + 1] as number;
        const cur = row[r] as number;
        const pb = rootToBlockIdx[root[pred] as number] as number;
        const cb = rootToBlockIdx[root[cur] as number] as number;
        if (pb === cb || pb < 0 || cb < 0) {
          continue;
        }
        const predItem = items[pred];
        const curItem = items[cur];
        if (!predItem || !curItem) continue;
        const sep = minItemSeparation(predItem, curItem);
        const weight = (delta[pred] as number) + predItem.width + sep - (delta[cur] as number);
        edgeTo[edgeCount] = cb;
        edgeWeight[edgeCount] = weight;
        edgeNext[edgeCount] = -1;
        if ((edgeHead[pb] as number) === -1) {
          edgeHead[pb] = edgeCount;
        } else {
          edgeNext[edgeTail[pb] as number] = edgeCount;
        }
        edgeTail[pb] = edgeCount;
        edgeCount += 1;
        inDegree[cb] = (inDegree[cb] as number) + 1;
      }
    } else {
      for (let r = 1; r < rowLen; r += 1) {
        const pred = row[r - 1] as number;
        const cur = row[r] as number;
        const pb = rootToBlockIdx[root[pred] as number] as number;
        const cb = rootToBlockIdx[root[cur] as number] as number;
        if (pb === cb || pb < 0 || cb < 0) {
          continue;
        }
        const predItem = items[pred];
        const curItem = items[cur];
        if (!predItem || !curItem) continue;
        const sep = minItemSeparation(predItem, curItem);
        const weight = (delta[pred] as number) + predItem.width + sep - (delta[cur] as number);
        edgeTo[edgeCount] = cb;
        edgeWeight[edgeCount] = weight;
        edgeNext[edgeCount] = -1;
        if ((edgeHead[pb] as number) === -1) {
          edgeHead[pb] = edgeCount;
        } else {
          edgeNext[edgeTail[pb] as number] = edgeCount;
        }
        edgeTail[pb] = edgeCount;
        edgeCount += 1;
        inDegree[cb] = (inDegree[cb] as number) + 1;
      }
    }
  }

  // Kahn's topological sort (guaranteed acyclic by monotonic vertical alignment).
  let qHead = 0;
  let qTail = 0;
  for (let b = 0; b < blockCount; b += 1) {
    if (inDegree[b] === 0) {
      queue[qTail] = b;
      qTail += 1;
    }
  }
  let topoLen = 0;
  while (qHead < qTail) {
    const b = queue[qHead] as number;
    qHead += 1;
    topo[topoLen] = b;
    topoLen += 1;
    for (let e = edgeHead[b] as number; e !== -1; e = edgeNext[e] as number) {
      const nxt = edgeTo[e] as number;
      const nextDeg = (inDegree[nxt] as number) - 1;
      inDegree[nxt] = nextDeg;
      if (nextDeg === 0) {
        queue[qTail] = nxt;
        qTail += 1;
      }
    }
  }

  // Pass 1: leftmost valid coordinates + tight-driver sink class labeling.
  for (let b = 0; b < blockCount; b += 1) {
    bx[b] = -(blockMinDelta[b] as number);
    sink[b] = b;
  }

  for (let t = 0; t < topoLen; t += 1) {
    const b = topo[t] as number;
    const bxB = bx[b] as number;
    const sinkB = sink[b] as number;
    for (let e = edgeHead[b] as number; e !== -1; e = edgeNext[e] as number) {
      const to = edgeTo[e] as number;
      const candidate = bxB + (edgeWeight[e] as number);
      if (candidate > (bx[to] as number)) {
        bx[to] = candidate;
        sink[to] = sinkB;
      }
    }
  }

  // Pass 2: compact sink classes rightward in reverse topological order without violating any edge.
  classHead.fill(-1, 0, blockCount);
  let classCount = 0;
  for (let t = topoLen - 1; t >= 0; t -= 1) {
    const b = topo[t] as number;
    const s = sink[b] as number;
    classNext[b] = -1;
    if ((classHead[s] as number) === -1) {
      classHead[s] = b;
      classOrder[classCount] = s;
      classCount += 1;
    } else {
      classNext[classTail[s] as number] = b;
    }
    classTail[s] = b;
  }

  for (let c = 0; c < classCount; c += 1) {
    const cls = classOrder[c] as number;
    let minSlack = Number.POSITIVE_INFINITY;
    for (let b = classHead[cls] as number; b !== -1; b = classNext[b] as number) {
      const bxB = bx[b] as number;
      for (let e = edgeHead[b] as number; e !== -1; e = edgeNext[e] as number) {
        const to = edgeTo[e] as number;
        if (sink[to] === cls) {
          continue;
        }
        const slack = (bx[to] as number) - (bxB + (edgeWeight[e] as number));
        if (slack < minSlack) {
          minSlack = slack;
        }
      }
    }
    if (Number.isFinite(minSlack) && minSlack > 0) {
      for (let b = classHead[cls] as number; b !== -1; b = classNext[b] as number) {
        bx[b] = (bx[b] as number) + minSlack;
      }
    }
  }

  if (mirrorHorizontal) {
    for (let i = 0; i < total; i += 1) {
      const bIdx = rootToBlockIdx[root[i] as number] as number;
      const raw = (bx[bIdx] as number) + (delta[i] as number);
      outCoords[i] = -raw - (items[i]?.width ?? 0);
    }
  } else {
    for (let i = 0; i < total; i += 1) {
      const bIdx = rootToBlockIdx[root[i] as number] as number;
      outCoords[i] = (bx[bIdx] as number) + (delta[i] as number);
    }
  }
}

const PAVA_MAX_SWEEPS = 25;
const PAVA_CONVERGENCE_EPSILON_PX = 0.5;
const PAVA_SOR_OMEGA = 1.18;
const PAVA_UNIT_UP_WEIGHT = 1.0;
const PAVA_UNIT_DOWN_WEIGHT = 1.6;
const PAVA_DUMMY_INNER_WEIGHT = 12.0;
const PAVA_DUMMY_OUTER_WEIGHT = 1.6;
const PAVA_BK_ANCHOR_WEIGHT = 1.0;
const PAVA_ISOLATED_WEIGHT = 0.05;
const EMPTY_NEIGHBORS: readonly IndexedNeighbor[] = [];

export interface PavaConvergenceStats {
  sweepsRun: number;
  converged: boolean;
  finalMaxDelta: number;
  readonly sweepMaxDeltas: number[];
}

/**
 * Brandes-Kopf 4-pass directional horizontal coordinate assignment (`BKNodePlacer`) in O(V + E).
 * Honors full UnitFootprint widths, virtual dummy-channel widths, and marriage port offsets
 * while strictly guaranteeing zero horizontal overlap in every generation band.
 */
export function assignBrandesKopfX(graph: LayeredGraph, leftPad: number): ReadonlyMap<string, number> {
  return assignBrandesKopfXCore(graph, leftPad, undefined);
}

/**
 * Variant of `assignBrandesKopfX` that also returns PAVA relaxation convergence diagnostics
 * for regression testing and performance verification.
 */
export function assignBrandesKopfXWithStats(
  graph: LayeredGraph,
  leftPad: number
): {
  readonly coords: ReadonlyMap<string, number>;
  readonly pavaStats: PavaConvergenceStats;
} {
  const pavaStats: PavaConvergenceStats = {
    sweepsRun: 0,
    converged: true,
    finalMaxDelta: 0,
    sweepMaxDeltas: [],
  };
  const coords = assignBrandesKopfXCore(graph, leftPad, pavaStats);
  return { coords, pavaStats };
}

function assignBrandesKopfXCore(
  graph: LayeredGraph,
  leftPad: number,
  pavaStats: PavaConvergenceStats | undefined
): ReadonlyMap<string, number> {
  const result = new Map<string, number>();
  const numLayers = graph.layers.length;
  let totalItems = 0;
  for (const layer of graph.layers) {
    totalItems += layer.length;
  }
  if (totalItems === 0) {
    return result;
  }

  const prepared = buildPreparedPassGraph(graph);
  const scratch = createBKScratch(totalItems);
  const rawUL = new Float64Array(totalItems);
  const rawUR = new Float64Array(totalItems);
  const rawDL = new Float64Array(totalItems);
  const rawDR = new Float64Array(totalItems);

  runVerticalAlignmentAndCompaction(prepared, 'up', false, scratch, rawUL);
  runVerticalAlignmentAndCompaction(prepared, 'down', false, scratch, rawDL);
  runVerticalAlignmentAndCompaction(prepared, 'up', true, scratch, rawUR);
  runVerticalAlignmentAndCompaction(prepared, 'down', true, scratch, rawDR);

  const leftItems = prepared.items;

  const passes: readonly { readonly coords: Float64Array; readonly alignSide: 'left' | 'right' }[] = [
    { coords: rawUL, alignSide: 'left' },
    { coords: rawUR, alignSide: 'right' },
    { coords: rawDL, alignSide: 'left' },
    { coords: rawDR, alignSide: 'right' },
  ];

  // Brandes-Kopf Algorithm 4: align all 4 passes to the narrowest layout, then take balanced median.
  let minSpanWidth = Number.POSITIVE_INFINITY;
  let refMin = 0;
  let refMax = 0;
  const passMin = new Float64Array(4);
  const passMax = new Float64Array(4);

  for (const [p, pass] of passes.entries()) {
    const coords = pass.coords;
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < totalItems; i += 1) {
      const x0 = coords[i] ?? 0;
      const x1 = x0 + (leftItems[i]?.width ?? 0);
      if (x0 < lo) lo = x0;
      if (x1 > hi) hi = x1;
    }
    passMin[p] = lo;
    passMax[p] = hi;
    const span = hi - lo;
    if (span < minSpanWidth) {
      minSpanWidth = span;
      refMin = lo;
      refMax = hi;
    }
  }

  const shifts = new Float64Array(4);
  for (const [p, pass] of passes.entries()) {
    shifts[p] = pass.alignSide === 'left' ? refMin - (passMin[p] ?? 0) : refMax - (passMax[p] ?? 0);
  }

  const finalX = new Float64Array(totalItems);
  const s0 = shifts[0] ?? 0;
  const s1 = shifts[1] ?? 0;
  const s2 = shifts[2] ?? 0;
  const s3 = shifts[3] ?? 0;
  for (let i = 0; i < totalItems; i += 1) {
    let b0 = (rawUL[i] ?? 0) + s0;
    let b1 = (rawUR[i] ?? 0) + s1;
    let b2 = (rawDL[i] ?? 0) + s2;
    let b3 = (rawDR[i] ?? 0) + s3;
    // 4-element sorting network (branchless, zero allocations).
    if (b0 > b1) {
      const t = b0;
      b0 = b1;
      b1 = t;
    }
    if (b2 > b3) {
      const t = b2;
      b2 = b3;
      b3 = t;
    }
    if (b0 > b2) {
      const t = b0;
      b0 = b2;
      b2 = t;
    }
    if (b1 > b3) {
      const t = b1;
      b1 = b3;
      b3 = t;
    }
    if (b1 > b2) {
      const t = b1;
      b1 = b2;
      b2 = t;
    }
    finalX[i] = Math.round((b1 + b2) / 2);
  }

  // Enforce non-overlap after BK median.
  for (const row of prepared.layers) {
    for (let r = 1; r < row.length; r += 1) {
      const prev = row[r - 1] as number;
      const cur = row[r] as number;
      const prevItem = leftItems[prev] as LayerItem;
      const curItem = leftItems[cur] as LayerItem;
      const minAllowed = (finalX[prev] as number) + prevItem.width + minItemSeparation(prevItem, curItem);
      if ((finalX[cur] as number) < minAllowed) {
        finalX[cur] = minAllowed;
      }
    }
  }

  // Exact O(k) Pool Adjacent Violators (PAVA) isotonic regression on a single layer:
  // minimizes sum_r w[r] * (x[r] - desired[r])^2 subject to x[r] - x[r-1] >= prev.width + sep.
  const maxRowLen = prepared.layers.reduce((m, row) => Math.max(m, row.length), 1);
  const pavaBlockVal = new Float64Array(maxRowLen);
  const pavaBlockW = new Float64Array(maxRowLen);
  const pavaBlockCount = new Int32Array(maxRowLen);

  const { upperNeighbors, lowerNeighbors, conflictedEdges } = prepared;

  const spanMidpointTarget = (nbrs: readonly IndexedNeighbor[]): number => {
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    for (const ref of nbrs) {
      const t = (finalX[ref.neighborIdx] as number) + ref.neighborPortX - ref.selfPortX;
      if (t < lo) lo = t;
      if (t > hi) hi = t;
    }
    return (lo + hi) / 2;
  };

  // Precompute sweep-invariant cumulative separation prefixes once per layer in a flat buffer.
  const pavaPrefixes = new Float64Array(totalItems);
  const layerPrefixOffset = new Int32Array(numLayers);
  let prefixCursor = 0;
  for (let l = 0; l < numLayers; l += 1) {
    layerPrefixOffset[l] = prefixCursor;
    const row = prepared.layers[l] as readonly number[];
    if (row.length > 0) {
      pavaPrefixes[prefixCursor] = 0;
      for (let r = 1; r < row.length; r += 1) {
        const prevItem = leftItems[row[r - 1] as number] as LayerItem;
        const curItem = leftItems[row[r] as number] as LayerItem;
        pavaPrefixes[prefixCursor + r] =
          (pavaPrefixes[prefixCursor + r - 1] as number) +
          prevItem.width +
          minItemSeparation(prevItem, curItem);
      }
      prefixCursor += row.length;
    }
  }

  // Precompute sweep-invariant per-item active neighbor subsets, symmetric weights, and BK-median anchor terms once.
  const relaxUpNbrs: (readonly IndexedNeighbor[])[] = new Array(totalItems);
  const relaxDownNbrs: (readonly IndexedNeighbor[])[] = new Array(totalItems);
  const relaxUpWeight = new Float64Array(totalItems);
  const relaxDownWeight = new Float64Array(totalItems);
  const relaxAnchorTerm = new Float64Array(totalItems);
  const relaxTotalWeight = new Float64Array(totalItems);
  let hasDummies = false;

  for (let idx = 0; idx < totalItems; idx += 1) {
    const item = leftItems[idx] as LayerItem;
    const ups = upperNeighbors[idx] as readonly IndexedNeighbor[];
    const downs = lowerNeighbors[idx] as readonly IndexedNeighbor[];

    if (item.kind === 'dummy') {
      hasDummies = true;
      let wUp = 0;
      if (ups.length > 0) {
        let hasInnerUp = false;
        for (const ref of ups) {
          if (ref.isInnerSegment) {
            hasInnerUp = true;
            break;
          }
        }
        wUp = hasInnerUp ? PAVA_DUMMY_INNER_WEIGHT : PAVA_DUMMY_OUTER_WEIGHT;
        relaxUpNbrs[idx] = ups;
      } else {
        relaxUpNbrs[idx] = EMPTY_NEIGHBORS;
      }

      let wDown = 0;
      if (downs.length > 0) {
        let hasInnerDown = false;
        for (const ref of downs) {
          if (ref.isInnerSegment) {
            hasInnerDown = true;
            break;
          }
        }
        wDown = hasInnerDown ? PAVA_DUMMY_INNER_WEIGHT : PAVA_DUMMY_OUTER_WEIGHT;
        relaxDownNbrs[idx] = downs;
      } else {
        relaxDownNbrs[idx] = EMPTY_NEIGHBORS;
      }

      const wSum = wUp + wDown;
      relaxUpWeight[idx] = wUp;
      relaxDownWeight[idx] = wDown;
      if (wSum > 0) {
        relaxAnchorTerm[idx] = (finalX[idx] as number) * PAVA_BK_ANCHOR_WEIGHT;
        relaxTotalWeight[idx] = wSum + PAVA_BK_ANCHOR_WEIGHT;
      } else {
        relaxTotalWeight[idx] = PAVA_ISOLATED_WEIGHT;
      }
    } else if (ups.length > 0 || downs.length > 0) {
      let activeUpCount = 0;
      for (const ref of ups) {
        if (conflictedEdges[ref.edgeIdx] === 0) activeUpCount += 1;
      }
      let activeDownCount = 0;
      for (const ref of downs) {
        if (conflictedEdges[ref.edgeIdx] === 0) activeDownCount += 1;
      }

      const useIgnore = activeUpCount > 0 || activeDownCount > 0;
      let effUps: readonly IndexedNeighbor[];
      if (!useIgnore || activeUpCount === ups.length) {
        effUps = ups;
      } else if (activeUpCount === 0) {
        effUps = EMPTY_NEIGHBORS;
      } else {
        const filtered: IndexedNeighbor[] = [];
        for (const ref of ups) {
          if (conflictedEdges[ref.edgeIdx] === 0) filtered.push(ref);
        }
        effUps = filtered;
      }

      let effDowns: readonly IndexedNeighbor[];
      if (!useIgnore || activeDownCount === downs.length) {
        effDowns = downs;
      } else if (activeDownCount === 0) {
        effDowns = EMPTY_NEIGHBORS;
      } else {
        const filtered: IndexedNeighbor[] = [];
        for (const ref of downs) {
          if (conflictedEdges[ref.edgeIdx] === 0) filtered.push(ref);
        }
        effDowns = filtered;
      }

      const wUp = effUps.length * PAVA_UNIT_UP_WEIGHT;
      const wDown = effDowns.length * PAVA_UNIT_DOWN_WEIGHT;
      relaxUpNbrs[idx] = effUps;
      relaxDownNbrs[idx] = effDowns;
      relaxUpWeight[idx] = wUp;
      relaxDownWeight[idx] = wDown;
      relaxAnchorTerm[idx] = (finalX[idx] as number) * PAVA_BK_ANCHOR_WEIGHT;
      relaxTotalWeight[idx] = wUp + wDown + PAVA_BK_ANCHOR_WEIGHT;
    } else {
      relaxUpNbrs[idx] = EMPTY_NEIGHBORS;
      relaxDownNbrs[idx] = EMPTY_NEIGHBORS;
      relaxUpWeight[idx] = 0;
      relaxDownWeight[idx] = 0;
      relaxTotalWeight[idx] = PAVA_ISOLATED_WEIGHT;
    }
  }

  const relaxLayerPava = (layerIdx: number, omega: number): number => {
    const row = prepared.layers[layerIdx] as readonly number[];
    const k = row.length;
    if (k === 0) return 0;
    const prefixBase = layerPrefixOffset[layerIdx] as number;

    let top = 0;
    for (let r = 0; r < k; r += 1) {
      const idx = row[r] as number;
      const wUp = relaxUpWeight[idx] as number;
      const wDown = relaxDownWeight[idx] as number;
      const weight = relaxTotalWeight[idx] as number;
      const prevX = finalX[idx] as number;
      let desired = prevX;

      if (wUp > 0 || wDown > 0) {
        const upTarget = wUp > 0 ? spanMidpointTarget(relaxUpNbrs[idx] as readonly IndexedNeighbor[]) : 0;
        const downTarget =
          wDown > 0 ? spanMidpointTarget(relaxDownNbrs[idx] as readonly IndexedNeighbor[]) : 0;
        desired = (upTarget * wUp + downTarget * wDown + (relaxAnchorTerm[idx] as number)) / weight;
        if (omega !== 1) {
          desired = prevX + omega * (desired - prevX);
        }
      }

      let curVal = desired - (pavaPrefixes[prefixBase + r] as number);
      let curW = weight;
      let curCount = 1;

      while (top > 0 && (pavaBlockVal[top - 1] as number) > curVal) {
        top -= 1;
        const prevW = pavaBlockW[top] as number;
        const totalW = prevW + curW;
        curVal = ((pavaBlockVal[top] as number) * prevW + curVal * curW) / totalW;
        curW = totalW;
        curCount += pavaBlockCount[top] as number;
      }
      pavaBlockVal[top] = curVal;
      pavaBlockW[top] = curW;
      pavaBlockCount[top] = curCount;
      top += 1;
    }

    let layerMaxDelta = 0;
    let cursor = 0;
    for (let b = 0; b < top; b += 1) {
      const val = pavaBlockVal[b] as number;
      const count = pavaBlockCount[b] as number;
      for (let c = 0; c < count; c += 1) {
        const itemIdx = row[cursor] as number;
        const nextX = val + (pavaPrefixes[prefixBase + cursor] as number);
        const delta = Math.abs(nextX - (finalX[itemIdx] as number));
        if (delta > layerMaxDelta) {
          layerMaxDelta = delta;
        }
        finalX[itemIdx] = nextX;
        cursor += 1;
      }
    }
    return layerMaxDelta;
  };

  if (numLayers > 1) {
    let converged = false;
    let finalMaxDelta = 0;
    let sweepsRun = 0;
    let omega = PAVA_SOR_OMEGA;
    let prevUpDelta = Number.POSITIVE_INFINITY;
    let prevDownDelta = Number.POSITIVE_INFINITY;

    for (let sweep = 0; sweep < PAVA_MAX_SWEEPS; sweep += 1) {
      let sweepMaxDelta = 0;
      const isUpSweep = sweep % 2 === 0;
      if (isUpSweep) {
        for (let l = numLayers - 2; l >= 0; l -= 1) {
          const d = relaxLayerPava(l, omega);
          if (d > sweepMaxDelta) sweepMaxDelta = d;
        }
      } else {
        for (let l = 1; l < numLayers; l += 1) {
          const d = relaxLayerPava(l, omega);
          if (d > sweepMaxDelta) sweepMaxDelta = d;
        }
      }

      sweepsRun = sweep + 1;
      finalMaxDelta = sweepMaxDelta;
      if (pavaStats) {
        pavaStats.sweepMaxDeltas.push(sweepMaxDelta);
      }

      // Require at least one up sweep and one down sweep so every layer is relaxed before exiting.
      if (sweep >= 1 && sweepMaxDelta < PAVA_CONVERGENCE_EPSILON_PX) {
        converged = true;
        break;
      }

      // Adaptively damp back to Gauss-Seidel (omega = 1.0) if same-direction delta fails to decrease.
      const prevDirDelta = isUpSweep ? prevUpDelta : prevDownDelta;
      if (sweep >= 2 && omega > 1 && sweepMaxDelta >= prevDirDelta) {
        omega = 1;
      }
      if (isUpSweep) {
        prevUpDelta = sweepMaxDelta;
      } else {
        prevDownDelta = sweepMaxDelta;
      }
    }

    if (pavaStats) {
      pavaStats.sweepsRun = sweepsRun;
      pavaStats.converged = converged;
      pavaStats.finalMaxDelta = finalMaxDelta;
    }
  }

  const computeGlobalBounds = (): { minX: number; maxRight: number } => {
    let minX = Number.POSITIVE_INFINITY;
    let maxRight = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < totalItems; i += 1) {
      const x = finalX[i] as number;
      const right = x + (leftItems[i] as LayerItem).width;
      if (x < minX) minX = x;
      if (right > maxRight) maxRight = right;
    }
    return { minX, maxRight };
  };

  const clampInRow = (
    row: readonly number[],
    r: number,
    item: LayerItem,
    desiredX: number,
    globalMin: number,
    globalMaxRight: number
  ): number => {
    const minBound =
      r > 0
        ? (finalX[row[r - 1] as number] as number) +
          (leftItems[row[r - 1] as number] as LayerItem).width +
          minItemSeparation(leftItems[row[r - 1] as number] as LayerItem, item)
        : globalMin;
    const maxBound =
      r < row.length - 1
        ? (finalX[row[r + 1] as number] as number) -
          minItemSeparation(item, leftItems[row[r + 1] as number] as LayerItem) -
          item.width
        : globalMaxRight - item.width;
    return minBound <= maxBound
      ? Math.max(minBound, Math.min(maxBound, desiredX))
      : (finalX[row[r] as number] as number);
  };

  const visitedDummy = hasDummies ? new Uint8Array(totalItems) : undefined;
  for (let round = 0; round < 3; round += 1) {
    const bounds = computeGlobalBounds();
    let roundMaxDelta = 0;

    // Leaf centering under parents (top-down).
    for (let l = 1; l < numLayers; l += 1) {
      const row = prepared.layers[l] as readonly number[];
      for (let r = 0; r < row.length; r += 1) {
        const idx = row[r] as number;
        const item = leftItems[idx] as LayerItem;
        if (item.kind === 'dummy' || (lowerNeighbors[idx] as readonly IndexedNeighbor[]).length > 0) continue;
        const ups = upperNeighbors[idx] as readonly IndexedNeighbor[];
        if (ups.length === 0) continue;
        const nextX = clampInRow(row, r, item, spanMidpointTarget(ups), bounds.minX, bounds.maxRight);
        const delta = Math.abs(nextX - (finalX[idx] as number));
        if (delta > roundMaxDelta) roundMaxDelta = delta;
        finalX[idx] = nextX;
      }
    }

    // Align multi-rank dummy corridor chains as vertical shafts over their target child port.
    if (visitedDummy) {
      if (round > 0) {
        visitedDummy.fill(0);
      }
      for (let l = 1; l < numLayers - 1; l += 1) {
        const row = prepared.layers[l] as readonly number[];
        for (let r = 0; r < row.length; r += 1) {
          const startIdx = row[r] as number;
          if (visitedDummy[startIdx] === 1) continue;
          const startItem = leftItems[startIdx] as LayerItem;
          if (startItem.kind !== 'dummy') continue;
          const startUps = upperNeighbors[startIdx] as readonly IndexedNeighbor[];
          if (startUps.some((u) => (leftItems[u.neighborIdx] as LayerItem).kind === 'dummy')) continue;

          const chain: { readonly idx: number; readonly layerIdx: number; readonly rowPos: number }[] = [];
          let curIdx: number | undefined = startIdx;
          let curLayer = l;
          while (curIdx !== undefined && visitedDummy[curIdx] === 0) {
            visitedDummy[curIdx] = 1;
            chain.push({
              idx: curIdx,
              layerIdx: curLayer,
              rowPos: prepared.posInLayer[curIdx] as number,
            });
            const downs = lowerNeighbors[curIdx] as readonly IndexedNeighbor[];
            const nextDummy: IndexedNeighbor | undefined = downs.find(
              (d) => (leftItems[d.neighborIdx] as LayerItem).kind === 'dummy'
            );
            curIdx = nextDummy?.neighborIdx;
            curLayer += 1;
          }

          const lastEntry = chain[chain.length - 1] as { idx: number; layerIdx: number; rowPos: number };
          const firstEntry = chain[0] as { idx: number; layerIdx: number; rowPos: number };
          const tailDowns = lowerNeighbors[lastEntry.idx] as readonly IndexedNeighbor[];
          const headUps = upperNeighbors[firstEntry.idx] as readonly IndexedNeighbor[];
          if (tailDowns.length === 0 && headUps.length === 0) continue;
          const desiredX = tailDowns.length > 0 ? spanMidpointTarget(tailDowns) : spanMidpointTarget(headUps);

          let chainMin = bounds.minX;
          let chainMax = bounds.maxRight - startItem.width;
          for (const entry of chain) {
            const cRow = prepared.layers[entry.layerIdx] as readonly number[];
            const cItem = leftItems[entry.idx] as LayerItem;
            const minB =
              entry.rowPos > 0
                ? (finalX[cRow[entry.rowPos - 1] as number] as number) +
                  (leftItems[cRow[entry.rowPos - 1] as number] as LayerItem).width +
                  minItemSeparation(leftItems[cRow[entry.rowPos - 1] as number] as LayerItem, cItem)
                : bounds.minX;
            const maxB =
              entry.rowPos < cRow.length - 1
                ? (finalX[cRow[entry.rowPos + 1] as number] as number) -
                  minItemSeparation(cItem, leftItems[cRow[entry.rowPos + 1] as number] as LayerItem) -
                  cItem.width
                : bounds.maxRight - cItem.width;
            if (minB > chainMin) chainMin = minB;
            if (maxB < chainMax) chainMax = maxB;
          }

          if (chainMin <= chainMax) {
            const snappedX = Math.max(chainMin, Math.min(chainMax, desiredX));
            for (const entry of chain) {
              const delta = Math.abs(snappedX - (finalX[entry.idx] as number));
              if (delta > roundMaxDelta) roundMaxDelta = delta;
              finalX[entry.idx] = snappedX;
            }
          } else {
            // Open right-side neighbors just enough to keep multi-rank inner dummy shafts strictly vertical.
            const targetX = chainMin;
            for (const entry of chain) {
              const cRow = prepared.layers[entry.layerIdx] as readonly number[];
              const chainDelta = Math.abs(targetX - (finalX[entry.idx] as number));
              if (chainDelta > roundMaxDelta) roundMaxDelta = chainDelta;
              finalX[entry.idx] = targetX;
              for (let k = entry.rowPos + 1; k < cRow.length; k += 1) {
                const prevK = cRow[k - 1] as number;
                const curK = cRow[k] as number;
                const prevItem = leftItems[prevK] as LayerItem;
                const curItem = leftItems[curK] as LayerItem;
                const minAllowed =
                  (finalX[prevK] as number) + prevItem.width + minItemSeparation(prevItem, curItem);
                const curX = finalX[curK] as number;
                if (curX < minAllowed) {
                  const shiftDelta = minAllowed - curX;
                  if (shiftDelta > roundMaxDelta) roundMaxDelta = shiftDelta;
                  finalX[curK] = minAllowed;
                } else {
                  break;
                }
              }
            }
          }
        }
      }
    }

    // Parent span-midpoint centering (bottom-up).
    for (let l = numLayers - 2; l >= 0; l -= 1) {
      const row = prepared.layers[l] as readonly number[];
      for (let r = 0; r < row.length; r += 1) {
        const idx = row[r] as number;
        const item = leftItems[idx] as LayerItem;
        if (item.kind === 'dummy') continue;
        const downs = lowerNeighbors[idx] as readonly IndexedNeighbor[];
        if (downs.length === 0) continue;
        const nextX = clampInRow(row, r, item, spanMidpointTarget(downs), bounds.minX, bounds.maxRight);
        const delta = Math.abs(nextX - (finalX[idx] as number));
        if (delta > roundMaxDelta) roundMaxDelta = delta;
        finalX[idx] = nextX;
      }
    }

    if (roundMaxDelta < PAVA_CONVERGENCE_EPSILON_PX) {
      break;
    }
  }

  // Final integer rounding + strict non-overlap enforcement on every layer.
  let globalMinX = Number.POSITIVE_INFINITY;
  for (const row of prepared.layers) {
    for (let r = 0; r < row.length; r += 1) {
      const cur = row[r] as number;
      const curItem = leftItems[cur] as LayerItem;
      finalX[cur] = Math.round(finalX[cur] as number);
      if (r > 0) {
        const prev = row[r - 1] as number;
        const prevItem = leftItems[prev] as LayerItem;
        const minAllowed = (finalX[prev] as number) + prevItem.width + minItemSeparation(prevItem, curItem);
        if ((finalX[cur] as number) < minAllowed) {
          finalX[cur] = Math.ceil(minAllowed);
        }
      }
      const curX = finalX[cur] as number;
      if (curX < globalMinX) {
        globalMinX = curX;
      }
    }
  }

  const safeLeftPad = Number.isFinite(leftPad) ? leftPad : 0;
  const normalizeShift = Math.round(safeLeftPad - globalMinX);
  for (const [i, item] of leftItems.entries()) {
    result.set(item.id, Math.round((finalX[i] as number) + normalizeShift));
  }
  return result;
}
