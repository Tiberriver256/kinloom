export const BUS_LANE_SPACING = 14;

export interface BusConstraintInput {
  readonly id: string;
  readonly hubX: number;
  readonly dropXs: readonly number[];
  readonly railMinX: number;
  readonly railMaxX: number;
}

export interface BusTrackAssignment {
  readonly id: string;
  readonly trackIndex: number;
}

/**
 * Counts orthogonal crossings between two horizontal sibling buses in the same inter-generation
 * band when `upper` is assigned a higher (smaller Y) track than `lower`.
 */
export function countBusOrderCrossings(upper: BusConstraintInput, lower: BusConstraintInput): number {
  let crossings = 0;
  if (upper.railMaxX > upper.railMinX && lower.hubX > upper.railMinX && lower.hubX < upper.railMaxX) {
    crossings += 1;
  }
  if (lower.railMaxX > lower.railMinX) {
    for (const dx of upper.dropXs) {
      if (dx > lower.railMinX && dx < lower.railMaxX) {
        crossings += 1;
      }
    }
  }
  return crossings;
}

interface BusRoutingScratch {
  cap: number;
  edgeHead: Int32Array;
  inDegree: Int32Array;
  inWeight: Int32Array;
  outWeight: Int32Array;
  spans: Float64Array;
  minXs: Float64Array;
  maxXs: Float64Array;
  placed: Uint8Array;
  orderedIndices: Int32Array;
  tieRank: Int32Array;
  heap: Int32Array;
  edgeCap: number;
  edgeNext: Int32Array;
  edgeTo: Int32Array;
  edgeWeight: Int32Array;
}

const BUS_POOL_MAX_NODES = 1024;
let pooledBusScratch: BusRoutingScratch | null = null;

function acquireBusScratch(n: number): BusRoutingScratch {
  const minEdgeCap = Math.max(16, n * 4);
  if (pooledBusScratch && pooledBusScratch.cap >= n) {
    if (pooledBusScratch.edgeCap < minEdgeCap) {
      pooledBusScratch.edgeCap = minEdgeCap;
      pooledBusScratch.edgeNext = new Int32Array(minEdgeCap);
      pooledBusScratch.edgeTo = new Int32Array(minEdgeCap);
      pooledBusScratch.edgeWeight = new Int32Array(minEdgeCap);
    }
    return pooledBusScratch;
  }
  const cap = n <= BUS_POOL_MAX_NODES ? Math.max(32, n) : n;
  const edgeCap = Math.max(16, cap * 4);
  const scratch: BusRoutingScratch = {
    cap,
    edgeHead: new Int32Array(cap),
    inDegree: new Int32Array(cap),
    inWeight: new Int32Array(cap),
    outWeight: new Int32Array(cap),
    spans: new Float64Array(cap),
    minXs: new Float64Array(cap),
    maxXs: new Float64Array(cap),
    placed: new Uint8Array(cap),
    orderedIndices: new Int32Array(cap),
    tieRank: new Int32Array(cap),
    heap: new Int32Array(cap),
    edgeCap,
    edgeNext: new Int32Array(edgeCap),
    edgeTo: new Int32Array(edgeCap),
    edgeWeight: new Int32Array(edgeCap),
  };
  if (cap <= BUS_POOL_MAX_NODES) {
    pooledBusScratch = scratch;
  }
  return scratch;
}

/**
 * Port of ELK OrthogonalRoutingGenerator's vertical constraint graph for sibling buses.
 * Models crossing preferences as directed edges (A -> B when placing A above B yields fewer
 * crossings than B above A), breaks any cycle by minimum incoming crossing weight, and assigns
 * compact non-overlapping tracks (preserving >= 14px separation between tracks).
 */
export function assignBusTracksWithConstraintGraph(
  buses: readonly BusConstraintInput[]
): readonly BusTrackAssignment[] {
  const n = buses.length;
  if (n === 0) {
    return [];
  }
  if (n === 1) {
    const only = buses[0];
    return only ? [{ id: only.id, trackIndex: 0 }] : [];
  }
  if (n === 2) {
    const b0 = buses[0] as BusConstraintInput;
    const b1 = buses[1] as BusConstraintInput;
    const c01 = countBusOrderCrossings(b0, b1);
    const c10 = countBusOrderCrossings(b1, b0);
    let b0First: boolean;
    if (c01 !== c10) {
      b0First = c01 < c10;
    } else {
      const span0 = b0.railMaxX - b0.railMinX;
      const span1 = b1.railMaxX - b1.railMinX;
      if (span0 !== span1) {
        b0First = span0 > span1;
      } else if (b0.hubX !== b1.hubX) {
        b0First = b0.hubX < b1.hubX;
      } else {
        b0First = b0.id <= b1.id;
      }
    }
    return b0First
      ? [
          { id: b0.id, trackIndex: 0 },
          { id: b1.id, trackIndex: 1 },
        ]
      : [
          { id: b1.id, trackIndex: 0 },
          { id: b0.id, trackIndex: 1 },
        ];
  }

  const scratch = acquireBusScratch(n);
  const {
    edgeHead,
    inDegree,
    inWeight,
    outWeight,
    spans,
    minXs,
    maxXs,
    placed,
    orderedIndices,
    tieRank,
    heap,
  } = scratch;
  edgeHead.fill(-1, 0, n);
  inDegree.fill(0, 0, n);
  inWeight.fill(0, 0, n);
  outWeight.fill(0, 0, n);
  placed.fill(0, 0, n);

  let edgeCap = scratch.edgeCap;
  let edgeNext = scratch.edgeNext;
  let edgeTo = scratch.edgeTo;
  let edgeWeight = scratch.edgeWeight;
  let edgeCount = 0;
  const addOutEdge = (from: number, to: number, weight: number): void => {
    if (edgeCount === edgeCap) {
      const nextCap = edgeCap * 2;
      const nextNext = new Int32Array(nextCap);
      nextNext.set(edgeNext);
      edgeNext = nextNext;
      const nextTo = new Int32Array(nextCap);
      nextTo.set(edgeTo);
      edgeTo = nextTo;
      const nextW = new Int32Array(nextCap);
      nextW.set(edgeWeight);
      edgeWeight = nextW;
      edgeCap = nextCap;
      if (scratch.cap <= BUS_POOL_MAX_NODES && nextCap <= BUS_POOL_MAX_NODES * 16) {
        scratch.edgeCap = nextCap;
        scratch.edgeNext = edgeNext;
        scratch.edgeTo = edgeTo;
        scratch.edgeWeight = edgeWeight;
      }
    }
    edgeTo[edgeCount] = to;
    edgeWeight[edgeCount] = weight;
    edgeNext[edgeCount] = edgeHead[from] as number;
    edgeHead[from] = edgeCount;
    edgeCount += 1;
  };

  for (let i = 0; i < n; i += 1) {
    const bus = buses[i] as BusConstraintInput;
    spans[i] = bus.railMaxX - bus.railMinX;
    let minX = Math.min(bus.railMinX, bus.hubX);
    let maxX = Math.max(bus.railMaxX, bus.hubX);
    for (let k = 0; k < bus.dropXs.length; k += 1) {
      const dx = bus.dropXs[k] as number;
      if (dx < minX) minX = dx;
      if (dx > maxX) maxX = dx;
    }
    minXs[i] = minX;
    maxXs[i] = maxX;
  }

  // Sweep-line horizontal interval scan: only buses with overlapping X extents can cross.
  const sortedByMinX = new Array<number>(n);
  for (let i = 0; i < n; i += 1) {
    sortedByMinX[i] = i;
  }
  sortedByMinX.sort((a, b) => {
    const diff = (minXs[a] as number) - (minXs[b] as number);
    return diff !== 0 ? diff : a - b;
  });

  for (let a = 0; a < n; a += 1) {
    const i = sortedByMinX[a] as number;
    const busI = buses[i] as BusConstraintInput;
    const iMaxX = maxXs[i] as number;
    for (let b = a + 1; b < n; b += 1) {
      const j = sortedByMinX[b] as number;
      if ((minXs[j] as number) >= iMaxX) {
        break;
      }
      const busJ = buses[j] as BusConstraintInput;
      const cIJ = countBusOrderCrossings(busI, busJ);
      const cJI = countBusOrderCrossings(busJ, busI);
      if (cIJ < cJI) {
        const w = cJI - cIJ;
        addOutEdge(i, j, w);
        inDegree[j] = (inDegree[j] as number) + 1;
        inWeight[j] = (inWeight[j] as number) + w;
        outWeight[i] = (outWeight[i] as number) + w;
      } else if (cJI < cIJ) {
        const w = cIJ - cJI;
        addOutEdge(j, i, w);
        inDegree[i] = (inDegree[i] as number) + 1;
        inWeight[i] = (inWeight[i] as number) + w;
        outWeight[j] = (outWeight[j] as number) + w;
      }
    }
  }

  const compareTieBreak = (a: number, b: number): number => {
    const spanA = spans[a] as number;
    const spanB = spans[b] as number;
    if (spanA !== spanB) {
      return spanB - spanA;
    }
    const busA = buses[a] as BusConstraintInput;
    const busB = buses[b] as BusConstraintInput;
    if (busA.hubX !== busB.hubX) {
      return busA.hubX - busB.hubX;
    }
    if (busA.id < busB.id) return -1;
    if (busA.id > busB.id) return 1;
    return a - b;
  };

  const sortedByTieBreak = new Array<number>(n);
  for (let i = 0; i < n; i += 1) {
    sortedByTieBreak[i] = i;
  }
  sortedByTieBreak.sort(compareTieBreak);
  for (let rank = 0; rank < n; rank += 1) {
    tieRank[sortedByTieBreak[rank] as number] = rank;
  }

  // Binary min-heap keyed by tieRank for O((B + E) log B) Kahn topological selection.
  let heapSize = 0;
  const heapPush = (node: number): void => {
    let idx = heapSize;
    heapSize += 1;
    const nodeRank = tieRank[node] as number;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      const parentNode = heap[parent] as number;
      if ((tieRank[parentNode] as number) <= nodeRank) {
        break;
      }
      heap[idx] = parentNode;
      idx = parent;
    }
    heap[idx] = node;
  };
  const heapPop = (): number => {
    const top = heap[0] as number;
    heapSize -= 1;
    if (heapSize > 0) {
      const last = heap[heapSize] as number;
      const lastRank = tieRank[last] as number;
      let idx = 0;
      const half = heapSize >> 1;
      while (idx < half) {
        let child = (idx << 1) + 1;
        const right = child + 1;
        if (
          right < heapSize &&
          (tieRank[heap[right] as number] as number) < (tieRank[heap[child] as number] as number)
        ) {
          child = right;
        }
        const childNode = heap[child] as number;
        if (lastRank <= (tieRank[childNode] as number)) {
          break;
        }
        heap[idx] = childNode;
        idx = child;
      }
      heap[idx] = last;
    }
    return top;
  };

  for (let i = 0; i < n; i += 1) {
    if (inDegree[i] === 0) {
      heapPush(i);
    }
  }

  let hadCycleBreak = false;
  for (let step = 0; step < n; step += 1) {
    let chosen = -1;
    if (heapSize > 0) {
      chosen = heapPop();
    } else {
      hadCycleBreak = true;
      // Cycle break: pick the active bus with minimum incoming crossing weight.
      for (let i = 0; i < n; i += 1) {
        if (placed[i] === 1) {
          continue;
        }
        if (chosen === -1) {
          chosen = i;
          continue;
        }
        const inW = inWeight[i] as number;
        const chosenInW = inWeight[chosen] as number;
        if (inW !== chosenInW) {
          if (inW < chosenInW) {
            chosen = i;
          }
          continue;
        }
        const netI = (outWeight[i] as number) - inW;
        const netC = (outWeight[chosen] as number) - chosenInW;
        if (netI !== netC) {
          if (netI > netC) {
            chosen = i;
          }
          continue;
        }
        if ((tieRank[i] as number) < (tieRank[chosen] as number)) {
          chosen = i;
        }
      }
    }

    placed[chosen] = 1;
    orderedIndices[step] = chosen;
    for (let e = edgeHead[chosen] as number; e !== -1; e = edgeNext[e] as number) {
      const to = edgeTo[e] as number;
      if (placed[to] === 0) {
        const nextDeg = (inDegree[to] as number) - 1;
        inDegree[to] = nextDeg;
        inWeight[to] = (inWeight[to] as number) - (edgeWeight[e] as number);
        if (nextDeg === 0) {
          heapPush(to);
        }
      }
    }
  }

  // Local adjacent-swap polish is only needed after cycle breaking; skip disjoint pairs.
  if (hadCycleBreak) {
    for (let pass = 0; pass < n; pass += 1) {
      let swapped = false;
      for (let i = 0; i < n - 1; i += 1) {
        const a = orderedIndices[i] as number;
        const b = orderedIndices[i + 1] as number;
        if ((maxXs[a] as number) <= (minXs[b] as number) || (maxXs[b] as number) <= (minXs[a] as number)) {
          continue;
        }
        const busA = buses[a] as BusConstraintInput;
        const busB = buses[b] as BusConstraintInput;
        if (countBusOrderCrossings(busB, busA) < countBusOrderCrossings(busA, busB)) {
          orderedIndices[i] = b;
          orderedIndices[i + 1] = a;
          swapped = true;
        }
      }
      if (!swapped) {
        break;
      }
    }
  }

  const assignments: BusTrackAssignment[] = new Array(n);
  for (let i = 0; i < n; i += 1) {
    const bus = buses[orderedIndices[i] as number] as BusConstraintInput;
    assignments[i] = {
      id: bus.id,
      trackIndex: i,
    };
  }
  return assignments;
}
