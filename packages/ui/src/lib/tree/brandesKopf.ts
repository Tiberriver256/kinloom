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
    if (!items[srcIdx] || !items[tgtIdx]) {
      continue;
    }
    const srcPortX = edge.sourcePortOffsetX;
    const tgtPortX = edge.targetPortOffsetX;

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

/**
 * Brandes-Kopf 4-pass directional horizontal coordinate assignment (`BKNodePlacer`) in O(V + E).
 * Honors full UnitFootprint widths, virtual dummy-channel widths, and marriage port offsets
 * while strictly guaranteeing zero horizontal overlap in every generation band.
 */
export function assignBrandesKopfX(graph: LayeredGraph, leftPad: number): ReadonlyMap<string, number> {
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

  // Enforce integer non-overlap after rounding.
  let globalMinX = Number.POSITIVE_INFINITY;
  let globalMaxRight = Number.NEGATIVE_INFINITY;
  for (const row of prepared.layers) {
    for (let r = 0; r < row.length; r += 1) {
      const cur = row[r];
      if (cur === undefined) continue;
      const curItem = leftItems[cur];
      if (!curItem) continue;
      if (r > 0) {
        const prev = row[r - 1];
        const prevItem = prev !== undefined ? leftItems[prev] : undefined;
        if (prev !== undefined && prevItem) {
          const minAllowed = (finalX[prev] ?? 0) + prevItem.width + minItemSeparation(prevItem, curItem);
          if ((finalX[cur] ?? 0) < minAllowed) {
            finalX[cur] = Math.ceil(minAllowed);
          }
        }
      }
      const curX = finalX[cur] ?? 0;
      if (curX < globalMinX) {
        globalMinX = curX;
      }
      if (curX + curItem.width > globalMaxRight) {
        globalMaxRight = curX + curItem.width;
      }
    }
  }

  // Post-BK free-interval parent-over-children centering (O(V + E), strictly non-overlapping).
  const { upperNeighbors, lowerNeighbors } = prepared;
  for (let l = numLayers - 2; l >= 0; l -= 1) {
    const row = prepared.layers[l];
    if (!row) continue;
    for (let r = 0; r < row.length; r += 1) {
      const idx = row[r];
      if (idx === undefined) continue;
      const item = leftItems[idx];
      if (!item || item.kind === 'dummy') {
        continue;
      }
      const downs = lowerNeighbors[idx] ?? [];
      if (downs.length === 0) {
        continue;
      }
      let downMean = 0;
      for (const ref of downs) {
        downMean += (finalX[ref.neighborIdx] ?? 0) + ref.neighborPortX - ref.selfPortX;
      }
      const desiredX = Math.round(downMean / downs.length);
      const prevIdx = r > 0 ? row[r - 1] : undefined;
      const prevItem = prevIdx !== undefined ? leftItems[prevIdx] : undefined;
      const nextIdx = r < row.length - 1 ? row[r + 1] : undefined;
      const nextItem = nextIdx !== undefined ? leftItems[nextIdx] : undefined;
      const minBound =
        prevIdx !== undefined && prevItem
          ? (finalX[prevIdx] ?? 0) + prevItem.width + minItemSeparation(prevItem, item)
          : globalMinX;
      const maxBound =
        nextIdx !== undefined && nextItem
          ? (finalX[nextIdx] ?? 0) - minItemSeparation(item, nextItem) - item.width
          : globalMaxRight - item.width;
      if (minBound <= maxBound) {
        finalX[idx] = Math.round(Math.max(minBound, Math.min(maxBound, desiredX)));
      }
    }
  }

  // Pull childless leaf units cleanly beneath their parent port within free horizontal space.
  for (let l = 1; l < numLayers; l += 1) {
    const row = prepared.layers[l];
    if (!row) continue;
    for (let r = 0; r < row.length; r += 1) {
      const idx = row[r];
      if (idx === undefined) continue;
      const item = leftItems[idx];
      if (!item || item.kind === 'dummy' || (lowerNeighbors[idx]?.length ?? 0) > 0) {
        continue;
      }
      const ups = upperNeighbors[idx] ?? [];
      if (ups.length === 0) {
        continue;
      }
      let upMean = 0;
      for (const ref of ups) {
        upMean += (finalX[ref.neighborIdx] ?? 0) + ref.neighborPortX - ref.selfPortX;
      }
      const desiredX = Math.round(upMean / ups.length);
      const prevIdx = r > 0 ? row[r - 1] : undefined;
      const prevItem = prevIdx !== undefined ? leftItems[prevIdx] : undefined;
      const nextIdx = r < row.length - 1 ? row[r + 1] : undefined;
      const nextItem = nextIdx !== undefined ? leftItems[nextIdx] : undefined;
      const minBound =
        prevIdx !== undefined && prevItem
          ? (finalX[prevIdx] ?? 0) + prevItem.width + minItemSeparation(prevItem, item)
          : globalMinX;
      const maxBound =
        nextIdx !== undefined && nextItem
          ? (finalX[nextIdx] ?? 0) - minItemSeparation(item, nextItem) - item.width
          : globalMaxRight - item.width;
      if (minBound <= maxBound) {
        finalX[idx] = Math.round(Math.max(minBound, Math.min(maxBound, desiredX)));
      }
    }
  }

  globalMinX = Number.POSITIVE_INFINITY;
  for (let i = 0; i < totalItems; i += 1) {
    const x = finalX[i] ?? 0;
    if (x < globalMinX) {
      globalMinX = x;
    }
  }

  const normalizeShift = Math.round(leftPad - globalMinX);
  for (const [i, item] of leftItems.entries()) {
    result.set(item.id, Math.round((finalX[i] ?? 0) + normalizeShift));
  }
  return result;
}
