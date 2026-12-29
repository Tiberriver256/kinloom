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

function minItemSeparationFlags(leftIsDummy: number, rightIsDummy: number): number {
  if (leftIsDummy === 1 && rightIsDummy === 1) {
    return DUMMY_TO_DUMMY_GAP;
  }
  if (leftIsDummy === 1 || rightIsDummy === 1) {
    return DUMMY_TO_UNIT_GAP;
  }
  return ARCHIVAL_UNIT_GAP;
}

interface CsrBKAdj {
  readonly start: Int32Array;
  readonly nbr: Int32Array;
  readonly selfPortX: Float64Array;
  readonly nbrPortX: Float64Array;
  readonly isInner: Uint8Array;
  readonly edgeIdx: Int32Array;
}

interface PreparedPassGraph {
  readonly layers: readonly Int32Array[];
  readonly items: readonly LayerItem[];
  readonly itemWidth: Float64Array;
  readonly itemIsDummy: Uint8Array;
  readonly posInLayer: Int32Array;
  readonly layerLenOfItem: Int32Array;
  readonly upperAdj: CsrBKAdj;
  readonly lowerAdj: CsrBKAdj;
  readonly conflictedEdges: Uint8Array;
}

interface BKScratch {
  readonly cap: number;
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
  readonly rawUL: Float64Array;
  readonly rawUR: Float64Array;
  readonly rawDL: Float64Array;
  readonly rawDR: Float64Array;
  readonly finalX: Float64Array;
  readonly pavaBlockVal: Float64Array;
  readonly pavaBlockW: Float64Array;
  readonly pavaBlockCount: Int32Array;
  readonly pavaPrefixes: Float64Array;
  readonly relaxUpStart: Int32Array;
  readonly relaxDownStart: Int32Array;
  readonly relaxUpWeight: Float64Array;
  readonly relaxDownWeight: Float64Array;
  readonly relaxAnchorTerm: Float64Array;
  readonly relaxTotalWeight: Float64Array;
  readonly filterFlags: Uint8Array;
  readonly itemWidth: Float64Array;
  readonly itemIsDummy: Uint8Array;
  readonly posInLayer: Int32Array;
  readonly layerLenOfItem: Int32Array;
  readonly upStart: Int32Array;
  readonly downStart: Int32Array;
  readonly upCursor: Int32Array;
  readonly downCursor: Int32Array;
}

interface BKEdgeScratch {
  readonly cap: number;
  readonly tmpSrc: Int32Array;
  readonly tmpTgt: Int32Array;
  readonly tmpSrcPort: Float64Array;
  readonly tmpTgtPort: Float64Array;
  readonly tmpInner: Uint8Array;
  readonly tmpEdgeIdx: Int32Array;
  readonly upNbr: Int32Array;
  readonly upSelfPortX: Float64Array;
  readonly upNbrPortX: Float64Array;
  readonly upInner: Uint8Array;
  readonly upEdgeIdx: Int32Array;
  readonly downNbr: Int32Array;
  readonly downSelfPortX: Float64Array;
  readonly downNbrPortX: Float64Array;
  readonly downInner: Uint8Array;
  readonly downEdgeIdx: Int32Array;
  readonly conflictedEdges: Uint8Array;
  readonly relaxUpNbrIdx: Int32Array;
  readonly relaxUpPortDelta: Float64Array;
  readonly relaxDownNbrIdx: Int32Array;
  readonly relaxDownPortDelta: Float64Array;
}

const BK_POOL_MAX_ITEMS = 4096;
const BK_POOL_MAX_EDGES = 8192;
let pooledBKScratch: BKScratch | null = null;
let pooledBKEdgeScratch: BKEdgeScratch | null = null;

function acquireBKEdgeScratch(edgeCount: number): BKEdgeScratch {
  const needed = Math.max(1, edgeCount);
  if (pooledBKEdgeScratch && pooledBKEdgeScratch.cap >= needed) {
    return pooledBKEdgeScratch;
  }
  const cap = needed <= BK_POOL_MAX_EDGES ? Math.max(256, needed) : needed;
  const es: BKEdgeScratch = {
    cap,
    tmpSrc: new Int32Array(cap),
    tmpTgt: new Int32Array(cap),
    tmpSrcPort: new Float64Array(cap),
    tmpTgtPort: new Float64Array(cap),
    tmpInner: new Uint8Array(cap),
    tmpEdgeIdx: new Int32Array(cap),
    upNbr: new Int32Array(cap),
    upSelfPortX: new Float64Array(cap),
    upNbrPortX: new Float64Array(cap),
    upInner: new Uint8Array(cap),
    upEdgeIdx: new Int32Array(cap),
    downNbr: new Int32Array(cap),
    downSelfPortX: new Float64Array(cap),
    downNbrPortX: new Float64Array(cap),
    downInner: new Uint8Array(cap),
    downEdgeIdx: new Int32Array(cap),
    conflictedEdges: new Uint8Array(cap),
    relaxUpNbrIdx: new Int32Array(cap),
    relaxUpPortDelta: new Float64Array(cap),
    relaxDownNbrIdx: new Int32Array(cap),
    relaxDownPortDelta: new Float64Array(cap),
  };
  if (cap <= BK_POOL_MAX_EDGES) {
    pooledBKEdgeScratch = es;
  }
  return es;
}

function createBKScratch(total: number): BKScratch {
  if (pooledBKScratch && pooledBKScratch.cap >= total) {
    return pooledBKScratch;
  }
  const cap = total <= BK_POOL_MAX_ITEMS ? Math.max(128, total) : total;
  const scratch: BKScratch = {
    cap,
    root: new Int32Array(cap),
    align: new Int32Array(cap),
    delta: new Float64Array(cap),
    rootToBlockIdx: new Int32Array(cap),
    blockMinDelta: new Float64Array(cap),
    inDegree: new Int32Array(cap),
    topo: new Int32Array(cap),
    queue: new Int32Array(cap),
    bx: new Float64Array(cap),
    sink: new Int32Array(cap),
    edgeHead: new Int32Array(cap),
    edgeTail: new Int32Array(cap),
    edgeNext: new Int32Array(cap),
    edgeTo: new Int32Array(cap),
    edgeWeight: new Float64Array(cap),
    classOrder: new Int32Array(cap),
    classHead: new Int32Array(cap),
    classTail: new Int32Array(cap),
    classNext: new Int32Array(cap),
    rawUL: new Float64Array(cap),
    rawUR: new Float64Array(cap),
    rawDL: new Float64Array(cap),
    rawDR: new Float64Array(cap),
    finalX: new Float64Array(cap),
    pavaBlockVal: new Float64Array(cap),
    pavaBlockW: new Float64Array(cap),
    pavaBlockCount: new Int32Array(cap),
    pavaPrefixes: new Float64Array(cap),
    relaxUpStart: new Int32Array(cap + 1),
    relaxDownStart: new Int32Array(cap + 1),
    relaxUpWeight: new Float64Array(cap),
    relaxDownWeight: new Float64Array(cap),
    relaxAnchorTerm: new Float64Array(cap),
    relaxTotalWeight: new Float64Array(cap),
    filterFlags: new Uint8Array(cap),
    itemWidth: new Float64Array(cap),
    itemIsDummy: new Uint8Array(cap),
    posInLayer: new Int32Array(cap),
    layerLenOfItem: new Int32Array(cap),
    upStart: new Int32Array(cap + 1),
    downStart: new Int32Array(cap + 1),
    upCursor: new Int32Array(cap),
    downCursor: new Int32Array(cap),
  };
  if (cap <= BK_POOL_MAX_ITEMS) {
    pooledBKScratch = scratch;
  }
  return scratch;
}

function sortCsrBKAdj(adj: CsrBKAdj, posInLayer: Int32Array, total: number): void {
  const { start, nbr, selfPortX, nbrPortX, isInner, edgeIdx } = adj;
  for (let i = 0; i < total; i += 1) {
    const s = start[i] as number;
    const e = start[i + 1] as number;
    if (e - s <= 1) continue;
    for (let k = s + 1; k < e; k += 1) {
      const kNbr = nbr[k] as number;
      const kPos = posInLayer[kNbr] as number;
      const kNbrPort = nbrPortX[k] as number;
      const kSelfPort = selfPortX[k] as number;
      const kInner = isInner[k] as number;
      const kEdge = edgeIdx[k] as number;
      let j = k - 1;
      while (j >= s) {
        const jPos = posInLayer[nbr[j] as number] as number;
        if (jPos < kPos || (jPos === kPos && (nbrPortX[j] as number) <= kNbrPort)) {
          break;
        }
        nbr[j + 1] = nbr[j] as number;
        nbrPortX[j + 1] = nbrPortX[j] as number;
        selfPortX[j + 1] = selfPortX[j] as number;
        isInner[j + 1] = isInner[j] as number;
        edgeIdx[j + 1] = edgeIdx[j] as number;
        j -= 1;
      }
      nbr[j + 1] = kNbr;
      nbrPortX[j + 1] = kNbrPort;
      selfPortX[j + 1] = kSelfPort;
      isInner[j + 1] = kInner;
      edgeIdx[j + 1] = kEdge;
    }
  }
}

function buildPreparedPassGraph(
  graph: LayeredGraph,
  total: number,
  scratch: BKScratch,
  edgeScratch: BKEdgeScratch
): PreparedPassGraph {
  const numLayers = graph.layers.length;
  const items: LayerItem[] = new Array(total);
  const idToIdx = new Map<string, number>();
  const layers: Int32Array[] = new Array(numLayers);
  const { itemWidth, itemIsDummy, posInLayer, layerLenOfItem, upStart, downStart, upCursor, downCursor } =
    scratch;

  let cursor = 0;
  for (let l = 0; l < numLayers; l += 1) {
    const srcLayer = graph.layers[l] as readonly LayerItem[];
    const len = srcLayer.length;
    const row = new Int32Array(len);
    for (let r = 0; r < len; r += 1) {
      const item = srcLayer[r] as LayerItem;
      items[cursor] = item;
      itemWidth[cursor] = item.width;
      itemIsDummy[cursor] = item.kind === 'dummy' ? 1 : 0;
      idToIdx.set(item.id, cursor);
      row[r] = cursor;
      posInLayer[cursor] = r;
      layerLenOfItem[cursor] = len;
      cursor += 1;
    }
    layers[l] = row;
  }

  const edges = graph.edges;
  const edgeCount = edges.length;
  const {
    tmpSrc,
    tmpTgt,
    tmpSrcPort,
    tmpTgtPort,
    tmpInner,
    tmpEdgeIdx,
    upNbr,
    upSelfPortX,
    upNbrPortX,
    upInner,
    upEdgeIdx,
    downNbr,
    downSelfPortX,
    downNbrPortX,
    downInner,
    downEdgeIdx,
    conflictedEdges,
  } = edgeScratch;
  upStart.fill(0, 0, total + 1);
  downStart.fill(0, 0, total + 1);
  conflictedEdges.fill(0, 0, edgeCount);

  let validEdgeCount = 0;
  for (let e = 0; e < edgeCount; e += 1) {
    const edge = edges[e] as LayeredGraph['edges'][number];
    const srcIdx = idToIdx.get(edge.sourceId);
    const tgtIdx = idToIdx.get(edge.targetId);
    if (srcIdx === undefined || tgtIdx === undefined) {
      continue;
    }
    const srcPortX = Number.isFinite(edge.sourcePortOffsetX)
      ? edge.sourcePortOffsetX
      : (itemWidth[srcIdx] as number) / 2;
    const tgtPortX = Number.isFinite(edge.targetPortOffsetX)
      ? edge.targetPortOffsetX
      : (itemWidth[tgtIdx] as number) / 2;

    tmpSrc[validEdgeCount] = srcIdx;
    tmpTgt[validEdgeCount] = tgtIdx;
    tmpSrcPort[validEdgeCount] = srcPortX;
    tmpTgtPort[validEdgeCount] = tgtPortX;
    tmpInner[validEdgeCount] = edge.isInnerSegment ? 1 : 0;
    tmpEdgeIdx[validEdgeCount] = e;
    downStart[srcIdx + 1] = (downStart[srcIdx + 1] as number) + 1;
    upStart[tgtIdx + 1] = (upStart[tgtIdx + 1] as number) + 1;
    validEdgeCount += 1;
  }

  for (let i = 0; i < total; i += 1) {
    const ds = downStart[i] as number;
    const us = upStart[i] as number;
    downCursor[i] = ds;
    upCursor[i] = us;
    downStart[i + 1] = (downStart[i + 1] as number) + ds;
    upStart[i + 1] = (upStart[i + 1] as number) + us;
  }

  for (let k = 0; k < validEdgeCount; k += 1) {
    const srcIdx = tmpSrc[k] as number;
    const tgtIdx = tmpTgt[k] as number;
    const sp = tmpSrcPort[k] as number;
    const tp = tmpTgtPort[k] as number;
    const inn = tmpInner[k] as number;
    const eIdx = tmpEdgeIdx[k] as number;

    const dPos = downCursor[srcIdx] as number;
    downCursor[srcIdx] = dPos + 1;
    downNbr[dPos] = tgtIdx;
    downSelfPortX[dPos] = sp;
    downNbrPortX[dPos] = tp;
    downInner[dPos] = inn;
    downEdgeIdx[dPos] = eIdx;

    const uPos = upCursor[tgtIdx] as number;
    upCursor[tgtIdx] = uPos + 1;
    upNbr[uPos] = srcIdx;
    upSelfPortX[uPos] = tp;
    upNbrPortX[uPos] = sp;
    upInner[uPos] = inn;
    upEdgeIdx[uPos] = eIdx;
  }

  const upperAdj: CsrBKAdj = {
    start: upStart,
    nbr: upNbr,
    selfPortX: upSelfPortX,
    nbrPortX: upNbrPortX,
    isInner: upInner,
    edgeIdx: upEdgeIdx,
  };
  const lowerAdj: CsrBKAdj = {
    start: downStart,
    nbr: downNbr,
    selfPortX: downSelfPortX,
    nbrPortX: downNbrPortX,
    isInner: downInner,
    edgeIdx: downEdgeIdx,
  };

  if (validEdgeCount > 1) {
    sortCsrBKAdj(upperAdj, posInLayer, total);
    sortCsrBKAdj(lowerAdj, posInLayer, total);
  }

  // Brandes-Kopf Algorithm 1: mark Type-1 conflicts (non-inner edge crossing an inner dummy segment).
  for (let l = 1; l < numLayers - 1; l += 1) {
    const lowerRow = layers[l + 1];
    const upperLen = layers[l]?.length ?? 0;
    if (!lowerRow || lowerRow.length === 0 || upperLen === 0) {
      continue;
    }
    let k0 = 0;
    let scanStart = 0;
    for (let l1 = 0; l1 < lowerRow.length; l1 += 1) {
      const v = lowerRow[l1] as number;
      const uStart = upStart[v] as number;
      const uEnd = upStart[v + 1] as number;
      let innerUpperPos = -1;
      for (let u = uStart; u < uEnd; u += 1) {
        if (upInner[u] === 1) {
          innerUpperPos = posInLayer[upNbr[u] as number] as number;
          break;
        }
      }
      if (l1 === lowerRow.length - 1 || innerUpperPos >= 0) {
        const k1 = innerUpperPos >= 0 ? innerUpperPos : upperLen - 1;
        while (scanStart <= l1) {
          const w = lowerRow[scanStart] as number;
          const wStart = upStart[w] as number;
          const wEnd = upStart[w + 1] as number;
          for (let u = wStart; u < wEnd; u += 1) {
            if (upInner[u] === 1) {
              continue;
            }
            const uPos = posInLayer[upNbr[u] as number] as number;
            if (uPos < k0 || uPos > k1) {
              conflictedEdges[upEdgeIdx[u] as number] = 1;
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
    itemWidth,
    itemIsDummy,
    posInLayer,
    layerLenOfItem,
    upperAdj,
    lowerAdj,
    conflictedEdges,
  };
}

/**
 * Returns the CSR index of the m-th neighbor under mirrored horizontal ordering without allocating
 * a second sorted neighbor array. Reverses distinct (nbr, nbrPortX) groups while preserving ascending
 * edgeIdx order within identical-key multi-edge ties.
 */
function getMirroredNeighborCsrIdx(adj: CsrBKAdj, s: number, e: number, m: number): number {
  const revIdx = e - 1 - m;
  const targetNbr = adj.nbr[revIdx] as number;
  const targetPort = adj.nbrPortX[revIdx] as number;
  let runStart = revIdx;
  while (runStart > s) {
    const prev = runStart - 1;
    if (adj.nbr[prev] !== targetNbr || adj.nbrPortX[prev] !== targetPort) {
      break;
    }
    runStart -= 1;
  }
  let runEnd = revIdx;
  while (runEnd + 1 < e) {
    const next = runEnd + 1;
    if (adj.nbr[next] !== targetNbr || adj.nbrPortX[next] !== targetPort) {
      break;
    }
    runEnd += 1;
  }
  return runStart + (runEnd - revIdx);
}

function runVerticalAlignmentAndCompaction(
  prepared: PreparedPassGraph,
  verticalDir: 'up' | 'down',
  mirrorHorizontal: boolean,
  scratch: BKScratch,
  outCoords: Float64Array
): void {
  const {
    layers,
    items,
    itemWidth,
    itemIsDummy,
    posInLayer,
    layerLenOfItem,
    upperAdj,
    lowerAdj,
    conflictedEdges,
  } = prepared;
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
  const nbrAdj = verticalDir === 'up' ? upperAdj : lowerAdj;
  const {
    start: nbrStart,
    nbr: nbrIdxArr,
    selfPortX: nbrSelfPortArr,
    nbrPortX: nbrPortArr,
    edgeIdx: nbrEdgeIdxArr,
  } = nbrAdj;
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
      const s = nbrStart[v] as number;
      const e = nbrStart[v + 1] as number;
      const deg = e - s;
      if (deg === 0) {
        continue;
      }
      const m1 = (deg - 1) >> 1;
      const m2 = deg >> 1;
      for (let m = m1; m <= m2; m += 1) {
        if (align[v] !== v) {
          break;
        }
        const refIdx = mirrorHorizontal ? getMirroredNeighborCsrIdx(nbrAdj, s, e, m) : s + m;
        if (conflictedEdges[nbrEdgeIdxArr[refIdx] as number] === 1) {
          continue;
        }
        const u = nbrIdxArr[refIdx] as number;
        const uPos = mirrorHorizontal
          ? (layerLenOfItem[u] as number) - 1 - (posInLayer[u] as number)
          : (posInLayer[u] as number);
        if (lastAlignedPos < uPos) {
          const rootU = root[u] as number;
          align[u] = v;
          root[v] = rootU;
          align[v] = rootU;
          const nPortX = nbrPortArr[refIdx] as number;
          const sPortX = nbrSelfPortArr[refIdx] as number;
          const portDelta = mirrorHorizontal
            ? (itemWidth[u] as number) - nPortX - ((itemWidth[v] as number) - sPortX)
            : nPortX - sPortX;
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
        const sep = minItemSeparationFlags(itemIsDummy[pred] as number, itemIsDummy[cur] as number);
        const weight = (delta[pred] as number) + (itemWidth[pred] as number) + sep - (delta[cur] as number);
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
        const sep = minItemSeparationFlags(itemIsDummy[pred] as number, itemIsDummy[cur] as number);
        const weight = (delta[pred] as number) + (itemWidth[pred] as number) + sep - (delta[cur] as number);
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
      outCoords[i] = -raw - (itemWidth[i] as number);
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

export interface PavaConvergenceStats {
  sweepsRun: number;
  converged: boolean;
  finalMaxDelta: number;
  readonly sweepMaxDeltas: number[];
}

export interface IndexedBrandesKopfResult {
  readonly flatX: Float64Array;
  readonly dummyXById: ReadonlyMap<string, number>;
}

/**
 * Brandes-Kopf 4-pass directional horizontal coordinate assignment (`BKNodePlacer`) in O(V + E).
 * Honors full UnitFootprint widths, virtual dummy-channel widths, and marriage port offsets
 * while strictly guaranteeing zero horizontal overlap in every generation band.
 */
export function assignBrandesKopfX(graph: LayeredGraph, leftPad: number): ReadonlyMap<string, number> {
  const result = new Map<string, number>();
  const computed = assignBrandesKopfXInternal(graph, leftPad, undefined);
  if (!computed) {
    return result;
  }
  const { items, finalX, normalizeShift } = computed;
  for (let i = 0; i < items.length; i += 1) {
    result.set((items[i] as LayerItem).id, Math.round((finalX[i] as number) + normalizeShift));
  }
  return result;
}

const EMPTY_FLAT_X = new Float64Array(0);

/**
 * Zero-Map-overhead variant for `computeArchivalDiagramLayout`: normalizes coordinates in-place
 * inside the pooled `finalX` buffer in flat layer-order and only populates a Map for multi-gen
 * dummy nodes. Callers must consume `flatX` synchronously before the next BK call.
 */
export function assignBrandesKopfXIndexed(graph: LayeredGraph, leftPad: number): IndexedBrandesKopfResult {
  const dummyXById = new Map<string, number>();
  const computed = assignBrandesKopfXInternal(graph, leftPad, undefined);
  if (!computed) {
    return { flatX: EMPTY_FLAT_X, dummyXById };
  }
  const { items, itemIsDummy, finalX, normalizeShift } = computed;
  const total = items.length;
  for (let i = 0; i < total; i += 1) {
    const x = Math.round((finalX[i] as number) + normalizeShift);
    finalX[i] = x;
    if (itemIsDummy[i] === 1) {
      dummyXById.set((items[i] as LayerItem).id, x);
    }
  }
  return { flatX: finalX, dummyXById };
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
  const result = new Map<string, number>();
  const computed = assignBrandesKopfXInternal(graph, leftPad, pavaStats);
  if (computed) {
    const { items, finalX, normalizeShift } = computed;
    for (let i = 0; i < items.length; i += 1) {
      result.set((items[i] as LayerItem).id, Math.round((finalX[i] as number) + normalizeShift));
    }
  }
  return { coords: result, pavaStats };
}

function assignBrandesKopfXInternal(
  graph: LayeredGraph,
  leftPad: number,
  pavaStats: PavaConvergenceStats | undefined
): {
  readonly items: readonly LayerItem[];
  readonly itemIsDummy: Uint8Array;
  readonly finalX: Float64Array;
  readonly normalizeShift: number;
} | null {
  const numLayers = graph.layers.length;
  let totalItems = 0;
  for (let l = 0; l < numLayers; l += 1) {
    totalItems += (graph.layers[l] as readonly LayerItem[]).length;
  }
  if (totalItems === 0) {
    return null;
  }

  const scratch = createBKScratch(totalItems);
  const edgeScratch = acquireBKEdgeScratch(graph.edges.length);
  const prepared = buildPreparedPassGraph(graph, totalItems, scratch, edgeScratch);
  const { rawUL, rawUR, rawDL, rawDR, finalX, pavaBlockVal, pavaBlockW, pavaBlockCount, pavaPrefixes } =
    scratch;
  const { itemWidth, itemIsDummy } = prepared;

  runVerticalAlignmentAndCompaction(prepared, 'up', false, scratch, rawUL);
  runVerticalAlignmentAndCompaction(prepared, 'down', false, scratch, rawDL);
  runVerticalAlignmentAndCompaction(prepared, 'up', true, scratch, rawUR);
  runVerticalAlignmentAndCompaction(prepared, 'down', true, scratch, rawDR);

  const leftItems = prepared.items;

  // Brandes-Kopf Algorithm 4: align all 4 passes to the narrowest layout, then take balanced median.
  let minSpanWidth = Number.POSITIVE_INFINITY;
  let refMin = 0;
  let refMax = 0;
  const passCoords: readonly Float64Array[] = [rawUL, rawUR, rawDL, rawDR];
  const passMin0 = [0, 0, 0, 0];
  const passMax0 = [0, 0, 0, 0];

  for (let p = 0; p < 4; p += 1) {
    const coords = passCoords[p] as Float64Array;
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < totalItems; i += 1) {
      const x0 = coords[i] as number;
      const x1 = x0 + (itemWidth[i] as number);
      if (x0 < lo) lo = x0;
      if (x1 > hi) hi = x1;
    }
    passMin0[p] = lo;
    passMax0[p] = hi;
    const span = hi - lo;
    if (span < minSpanWidth) {
      minSpanWidth = span;
      refMin = lo;
      refMax = hi;
    }
  }

  const s0 = refMin - (passMin0[0] as number);
  const s1 = refMax - (passMax0[1] as number);
  const s2 = refMin - (passMin0[2] as number);
  const s3 = refMax - (passMax0[3] as number);
  for (let i = 0; i < totalItems; i += 1) {
    let b0 = (rawUL[i] as number) + s0;
    let b1 = (rawUR[i] as number) + s1;
    let b2 = (rawDL[i] as number) + s2;
    let b3 = (rawDR[i] as number) + s3;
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
  for (let l = 0; l < numLayers; l += 1) {
    const row = prepared.layers[l] as Int32Array;
    for (let r = 1; r < row.length; r += 1) {
      const prev = row[r - 1] as number;
      const cur = row[r] as number;
      const minAllowed =
        (finalX[prev] as number) +
        (itemWidth[prev] as number) +
        minItemSeparationFlags(itemIsDummy[prev] as number, itemIsDummy[cur] as number);
      if ((finalX[cur] as number) < minAllowed) {
        finalX[cur] = minAllowed;
      }
    }
  }

  const { upperAdj, lowerAdj, conflictedEdges } = prepared;
  const {
    start: upStartArr,
    nbr: upNbrArr,
    selfPortX: upSelfPortArr,
    nbrPortX: upNbrPortArr,
    isInner: upInnerArr,
    edgeIdx: upEdgeIdxArr,
  } = upperAdj;
  const {
    start: downStartArr,
    nbr: downNbrArr,
    selfPortX: downSelfPortArr,
    nbrPortX: downNbrPortArr,
    isInner: downInnerArr,
    edgeIdx: downEdgeIdxArr,
  } = lowerAdj;

  const spanMidpointTargetCsr = (adj: CsrBKAdj, nodeIdx: number): number => {
    const s = adj.start[nodeIdx] as number;
    const e = adj.start[nodeIdx + 1] as number;
    if (e - s === 1) {
      return (
        (finalX[adj.nbr[s] as number] as number) + (adj.nbrPortX[s] as number) - (adj.selfPortX[s] as number)
      );
    }
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    for (let k = s; k < e; k += 1) {
      const t =
        (finalX[adj.nbr[k] as number] as number) + (adj.nbrPortX[k] as number) - (adj.selfPortX[k] as number);
      if (t < lo) lo = t;
      if (t > hi) hi = t;
    }
    return (lo + hi) / 2;
  };

  // Precompute sweep-invariant cumulative separation prefixes once per layer in a flat buffer.
  const layerPrefixOffset = new Int32Array(numLayers);
  let prefixCursor = 0;
  for (let l = 0; l < numLayers; l += 1) {
    layerPrefixOffset[l] = prefixCursor;
    const row = prepared.layers[l] as Int32Array;
    if (row.length > 0) {
      pavaPrefixes[prefixCursor] = 0;
      for (let r = 1; r < row.length; r += 1) {
        const prev = row[r - 1] as number;
        const cur = row[r] as number;
        pavaPrefixes[prefixCursor + r] =
          (pavaPrefixes[prefixCursor + r - 1] as number) +
          (itemWidth[prev] as number) +
          minItemSeparationFlags(itemIsDummy[prev] as number, itemIsDummy[cur] as number);
      }
      prefixCursor += row.length;
    }
  }

  // Precompute sweep-invariant per-item active neighbor subsets in flat CSR typed arrays,
  // symmetric weights, and BK-median anchor terms once to eliminate object dereferences in PAVA sweeps.
  const {
    relaxUpStart,
    relaxDownStart,
    relaxUpWeight,
    relaxDownWeight,
    relaxAnchorTerm,
    relaxTotalWeight,
    filterFlags,
  } = scratch;
  filterFlags.fill(0, 0, totalItems);
  let totalUpActive = 0;
  let totalDownActive = 0;
  let hasDummies = false;

  for (let idx = 0; idx < totalItems; idx += 1) {
    relaxUpStart[idx] = totalUpActive;
    relaxDownStart[idx] = totalDownActive;
    const uStart = upStartArr[idx] as number;
    const uEnd = upStartArr[idx + 1] as number;
    const uLen = uEnd - uStart;
    const dStart = downStartArr[idx] as number;
    const dEnd = downStartArr[idx + 1] as number;
    const dLen = dEnd - dStart;

    if (itemIsDummy[idx] === 1) {
      hasDummies = true;
      let wUp = 0;
      if (uLen > 0) {
        let hasInnerUp = false;
        for (let u = uStart; u < uEnd; u += 1) {
          if (upInnerArr[u] === 1) {
            hasInnerUp = true;
            break;
          }
        }
        wUp = hasInnerUp ? PAVA_DUMMY_INNER_WEIGHT : PAVA_DUMMY_OUTER_WEIGHT;
        totalUpActive += uLen;
      }

      let wDown = 0;
      if (dLen > 0) {
        let hasInnerDown = false;
        for (let d = dStart; d < dEnd; d += 1) {
          if (downInnerArr[d] === 1) {
            hasInnerDown = true;
            break;
          }
        }
        wDown = hasInnerDown ? PAVA_DUMMY_INNER_WEIGHT : PAVA_DUMMY_OUTER_WEIGHT;
        totalDownActive += dLen;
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
    } else if (uLen > 0 || dLen > 0) {
      let activeUpCount = 0;
      for (let u = uStart; u < uEnd; u += 1) {
        if (conflictedEdges[upEdgeIdxArr[u] as number] === 0) activeUpCount += 1;
      }
      let activeDownCount = 0;
      for (let d = dStart; d < dEnd; d += 1) {
        if (conflictedEdges[downEdgeIdxArr[d] as number] === 0) activeDownCount += 1;
      }

      const useIgnore = activeUpCount > 0 || activeDownCount > 0;
      const effUpLen = !useIgnore || activeUpCount === uLen ? uLen : activeUpCount;
      const effDownLen = !useIgnore || activeDownCount === dLen ? dLen : activeDownCount;
      if (useIgnore && (activeUpCount !== uLen || activeDownCount !== dLen)) {
        filterFlags[idx] = 1;
      }

      totalUpActive += effUpLen;
      totalDownActive += effDownLen;
      const wUp = effUpLen * PAVA_UNIT_UP_WEIGHT;
      const wDown = effDownLen * PAVA_UNIT_DOWN_WEIGHT;
      relaxUpWeight[idx] = wUp;
      relaxDownWeight[idx] = wDown;
      relaxAnchorTerm[idx] = (finalX[idx] as number) * PAVA_BK_ANCHOR_WEIGHT;
      relaxTotalWeight[idx] = wUp + wDown + PAVA_BK_ANCHOR_WEIGHT;
    } else {
      relaxUpWeight[idx] = 0;
      relaxDownWeight[idx] = 0;
      relaxTotalWeight[idx] = PAVA_ISOLATED_WEIGHT;
    }
  }
  relaxUpStart[totalItems] = totalUpActive;
  relaxDownStart[totalItems] = totalDownActive;

  const { relaxUpNbrIdx, relaxUpPortDelta, relaxDownNbrIdx, relaxDownPortDelta } = edgeScratch;

  let upWrite = 0;
  let downWrite = 0;
  for (let idx = 0; idx < totalItems; idx += 1) {
    const onlyUnconflicted = filterFlags[idx] === 1;
    if ((relaxUpStart[idx + 1] as number) > (relaxUpStart[idx] as number)) {
      const uStart = upStartArr[idx] as number;
      const uEnd = upStartArr[idx + 1] as number;
      for (let u = uStart; u < uEnd; u += 1) {
        if (onlyUnconflicted && conflictedEdges[upEdgeIdxArr[u] as number] !== 0) continue;
        relaxUpNbrIdx[upWrite] = upNbrArr[u] as number;
        relaxUpPortDelta[upWrite] = (upNbrPortArr[u] as number) - (upSelfPortArr[u] as number);
        upWrite += 1;
      }
    }
    if ((relaxDownStart[idx + 1] as number) > (relaxDownStart[idx] as number)) {
      const dStart = downStartArr[idx] as number;
      const dEnd = downStartArr[idx + 1] as number;
      for (let d = dStart; d < dEnd; d += 1) {
        if (onlyUnconflicted && conflictedEdges[downEdgeIdxArr[d] as number] !== 0) continue;
        relaxDownNbrIdx[downWrite] = downNbrArr[d] as number;
        relaxDownPortDelta[downWrite] = (downNbrPortArr[d] as number) - (downSelfPortArr[d] as number);
        downWrite += 1;
      }
    }
  }

  const relaxLayerPava = (layerIdx: number, omega: number): number => {
    const row = prepared.layers[layerIdx] as Int32Array;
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
        let upTarget = 0;
        if (wUp > 0) {
          const uStart = relaxUpStart[idx] as number;
          const uEnd = relaxUpStart[idx + 1] as number;
          if (uEnd - uStart === 1) {
            upTarget =
              (finalX[relaxUpNbrIdx[uStart] as number] as number) + (relaxUpPortDelta[uStart] as number);
          } else {
            let lo = Number.POSITIVE_INFINITY;
            let hi = Number.NEGATIVE_INFINITY;
            for (let p = uStart; p < uEnd; p += 1) {
              const t = (finalX[relaxUpNbrIdx[p] as number] as number) + (relaxUpPortDelta[p] as number);
              if (t < lo) lo = t;
              if (t > hi) hi = t;
            }
            upTarget = (lo + hi) / 2;
          }
        }
        let downTarget = 0;
        if (wDown > 0) {
          const dStart = relaxDownStart[idx] as number;
          const dEnd = relaxDownStart[idx + 1] as number;
          if (dEnd - dStart === 1) {
            downTarget =
              (finalX[relaxDownNbrIdx[dStart] as number] as number) + (relaxDownPortDelta[dStart] as number);
          } else {
            let lo = Number.POSITIVE_INFINITY;
            let hi = Number.NEGATIVE_INFINITY;
            for (let p = dStart; p < dEnd; p += 1) {
              const t = (finalX[relaxDownNbrIdx[p] as number] as number) + (relaxDownPortDelta[p] as number);
              if (t < lo) lo = t;
              if (t > hi) hi = t;
            }
            downTarget = (lo + hi) / 2;
          }
        }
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
      const right = x + (itemWidth[i] as number);
      if (x < minX) minX = x;
      if (right > maxRight) maxRight = right;
    }
    return { minX, maxRight };
  };

  const clampInRow = (
    row: Int32Array,
    r: number,
    idx: number,
    desiredX: number,
    globalMin: number,
    globalMaxRight: number
  ): number => {
    const w = itemWidth[idx] as number;
    const isDum = itemIsDummy[idx] as number;
    const minBound =
      r > 0
        ? (finalX[row[r - 1] as number] as number) +
          (itemWidth[row[r - 1] as number] as number) +
          minItemSeparationFlags(itemIsDummy[row[r - 1] as number] as number, isDum)
        : globalMin;
    const maxBound =
      r < row.length - 1
        ? (finalX[row[r + 1] as number] as number) -
          minItemSeparationFlags(isDum, itemIsDummy[row[r + 1] as number] as number) -
          w
        : globalMaxRight - w;
    return minBound <= maxBound ? Math.max(minBound, Math.min(maxBound, desiredX)) : (finalX[idx] as number);
  };

  const visitedDummy = hasDummies ? new Uint8Array(totalItems) : undefined;
  for (let round = 0; round < 3; round += 1) {
    const bounds = computeGlobalBounds();
    let roundMaxDelta = 0;

    // Leaf centering under parents (top-down).
    for (let l = 1; l < numLayers; l += 1) {
      const row = prepared.layers[l] as Int32Array;
      for (let r = 0; r < row.length; r += 1) {
        const idx = row[r] as number;
        if (itemIsDummy[idx] === 1 || (downStartArr[idx + 1] as number) > (downStartArr[idx] as number)) {
          continue;
        }
        if ((upStartArr[idx + 1] as number) === (upStartArr[idx] as number)) continue;
        const nextX = clampInRow(
          row,
          r,
          idx,
          spanMidpointTargetCsr(upperAdj, idx),
          bounds.minX,
          bounds.maxRight
        );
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
        const row = prepared.layers[l] as Int32Array;
        for (let r = 0; r < row.length; r += 1) {
          const startIdx = row[r] as number;
          if (visitedDummy[startIdx] === 1 || itemIsDummy[startIdx] === 0) continue;
          let hasUpperDummy = false;
          for (let u = upStartArr[startIdx] as number; u < (upStartArr[startIdx + 1] as number); u += 1) {
            if (itemIsDummy[upNbrArr[u] as number] === 1) {
              hasUpperDummy = true;
              break;
            }
          }
          if (hasUpperDummy) continue;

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
            let nextDummyIdx: number | undefined;
            for (let d = downStartArr[curIdx] as number; d < (downStartArr[curIdx + 1] as number); d += 1) {
              const cand = downNbrArr[d] as number;
              if (itemIsDummy[cand] === 1) {
                nextDummyIdx = cand;
                break;
              }
            }
            curIdx = nextDummyIdx;
            curLayer += 1;
          }

          const lastEntry = chain[chain.length - 1] as { idx: number; layerIdx: number; rowPos: number };
          const firstEntry = chain[0] as { idx: number; layerIdx: number; rowPos: number };
          const hasTailDowns =
            (downStartArr[lastEntry.idx + 1] as number) > (downStartArr[lastEntry.idx] as number);
          const hasHeadUps =
            (upStartArr[firstEntry.idx + 1] as number) > (upStartArr[firstEntry.idx] as number);
          if (!hasTailDowns && !hasHeadUps) continue;
          const desiredX = hasTailDowns
            ? spanMidpointTargetCsr(lowerAdj, lastEntry.idx)
            : spanMidpointTargetCsr(upperAdj, firstEntry.idx);

          let chainMin = bounds.minX;
          let chainMax = bounds.maxRight - (itemWidth[startIdx] as number);
          for (const entry of chain) {
            const cRow = prepared.layers[entry.layerIdx] as Int32Array;
            const cIdx = entry.idx;
            const cWidth = itemWidth[cIdx] as number;
            const cDummy = itemIsDummy[cIdx] as number;
            const minB =
              entry.rowPos > 0
                ? (finalX[cRow[entry.rowPos - 1] as number] as number) +
                  (itemWidth[cRow[entry.rowPos - 1] as number] as number) +
                  minItemSeparationFlags(itemIsDummy[cRow[entry.rowPos - 1] as number] as number, cDummy)
                : bounds.minX;
            const maxB =
              entry.rowPos < cRow.length - 1
                ? (finalX[cRow[entry.rowPos + 1] as number] as number) -
                  minItemSeparationFlags(cDummy, itemIsDummy[cRow[entry.rowPos + 1] as number] as number) -
                  cWidth
                : bounds.maxRight - cWidth;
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
              const cRow = prepared.layers[entry.layerIdx] as Int32Array;
              const chainDelta = Math.abs(targetX - (finalX[entry.idx] as number));
              if (chainDelta > roundMaxDelta) roundMaxDelta = chainDelta;
              finalX[entry.idx] = targetX;
              for (let k = entry.rowPos + 1; k < cRow.length; k += 1) {
                const prevK = cRow[k - 1] as number;
                const curK = cRow[k] as number;
                const minAllowed =
                  (finalX[prevK] as number) +
                  (itemWidth[prevK] as number) +
                  minItemSeparationFlags(itemIsDummy[prevK] as number, itemIsDummy[curK] as number);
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
      const row = prepared.layers[l] as Int32Array;
      for (let r = 0; r < row.length; r += 1) {
        const idx = row[r] as number;
        if (itemIsDummy[idx] === 1) continue;
        if ((downStartArr[idx + 1] as number) === (downStartArr[idx] as number)) continue;
        const nextX = clampInRow(
          row,
          r,
          idx,
          spanMidpointTargetCsr(lowerAdj, idx),
          bounds.minX,
          bounds.maxRight
        );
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
  for (let l = 0; l < numLayers; l += 1) {
    const row = prepared.layers[l] as Int32Array;
    for (let r = 0; r < row.length; r += 1) {
      const cur = row[r] as number;
      finalX[cur] = Math.round(finalX[cur] as number);
      if (r > 0) {
        const prev = row[r - 1] as number;
        const minAllowed =
          (finalX[prev] as number) +
          (itemWidth[prev] as number) +
          minItemSeparationFlags(itemIsDummy[prev] as number, itemIsDummy[cur] as number);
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
  return { items: leftItems, itemIsDummy, finalX, normalizeShift };
}
