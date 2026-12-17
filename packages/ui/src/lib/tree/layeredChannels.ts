import { resolveUnitUnionPorts, type UnionPortSlot } from './layeredPorts.js';
import {
  ARCHIVAL_NODE_W,
  ARCHIVAL_SPOUSE_GAP,
  type ArchivalTreeModel,
  type TreeFamilyUnit,
} from './types.js';

export const DUMMY_CHANNEL_WIDTH = 24;
export const DUMMY_TO_UNIT_GAP = 22;
export const DUMMY_TO_DUMMY_GAP = 16;

export interface UnitFootprintSize {
  readonly width: number;
  readonly memberOffsetX: number;
}

export interface LayerUnitItem {
  readonly kind: 'unit';
  readonly id: string;
  readonly layerIndex: number;
  readonly unit: TreeFamilyUnit;
  readonly width: number;
  readonly memberOffsetX: number;
}

export interface LayerDummyItem {
  readonly kind: 'dummy';
  readonly id: string;
  readonly layerIndex: number;
  readonly width: number;
  readonly unionId: string;
  readonly childId: string;
  readonly sourceUnitId: string;
  readonly targetUnitId: string;
}

export type LayerItem = LayerUnitItem | LayerDummyItem;

export interface LayeredEdge {
  readonly sourceId: string;
  readonly targetId: string;
  readonly sourceLayer: number;
  readonly targetLayer: number;
  readonly sourcePortOffsetX: number;
  readonly targetPortOffsetX: number;
  readonly sourcePortNorm: number;
  readonly targetPortNorm: number;
  readonly isInnerSegment: boolean;
  readonly isDirect: boolean;
}

export interface DummyChainEntry {
  readonly layerIndex: number;
  readonly dummyId: string;
}

export interface LayeredGraph {
  readonly layers: readonly (readonly LayerItem[])[];
  readonly edges: readonly LayeredEdge[];
  readonly dummyChainsByEdgeKey: ReadonlyMap<string, readonly DummyChainEntry[]>;
  readonly portsByUnitId: ReadonlyMap<string, ReadonlyMap<string, UnionPortSlot>>;
}

export function makeLayeredEdgeKey(unionId: string, childId: string): string {
  return `${unionId}\0${childId}`;
}

interface PersonUnitLocation {
  readonly unitId: string;
  readonly layerIndex: number;
  readonly centerOffsetX: number;
  readonly normalizedOffset: number;
}

/**
 * Builds the layered graph of family units and inserts virtual channel dummy nodes into every
 * intermediate generation band whenever a parent-child edge spans more than one generation.
 */
export function buildLayeredGraphWithDummyChannels(
  model: ArchivalTreeModel,
  computeFootprint: (
    model: ArchivalTreeModel,
    unit: TreeFamilyUnit,
    ports: ReadonlyMap<string, UnionPortSlot>
  ) => UnitFootprintSize
): LayeredGraph {
  const numLayers = model.generations.length;
  const layers: LayerItem[][] = new Array(numLayers);
  const portsByUnitId = new Map<string, ReadonlyMap<string, UnionPortSlot>>();
  const unitItemById = new Map<string, LayerUnitItem>();
  const unitByUnionId = new Map<string, LayerUnitItem>();
  const personLocation = new Map<string, PersonUnitLocation>();
  const cardStride = ARCHIVAL_NODE_W + ARCHIVAL_SPOUSE_GAP;

  for (const [gSlot, gen] of model.generations.entries()) {
    const units = gen.units;
    const layer: LayerItem[] = [];
    for (const unit of units) {
      const portSlots = resolveUnitUnionPorts(model, unit);
      const portMap = new Map<string, UnionPortSlot>();
      for (const slot of portSlots) {
        portMap.set(slot.unionId, slot);
      }
      portsByUnitId.set(unit.id, portMap);

      const footprint = computeFootprint(model, unit, portMap);
      const item: LayerUnitItem = {
        kind: 'unit',
        id: unit.id,
        layerIndex: gSlot,
        unit,
        width: footprint.width,
        memberOffsetX: footprint.memberOffsetX,
      };
      layer.push(item);
      unitItemById.set(unit.id, item);

      for (const unionId of unit.unionIds) {
        unitByUnionId.set(unionId, item);
      }

      const memberCount = unit.orderedMemberIds.length;
      for (const [m, pid] of unit.orderedMemberIds.entries()) {
        const centerOffsetX = Math.round(footprint.memberOffsetX + m * cardStride + ARCHIVAL_NODE_W / 2);
        const normalizedOffset = memberCount <= 1 ? 0 : (m / (memberCount - 1) - 0.5) * 0.6;
        personLocation.set(pid, {
          unitId: unit.id,
          layerIndex: gSlot,
          centerOffsetX,
          normalizedOffset,
        });
      }
    }
    layers[gSlot] = layer;
  }

  const edges: LayeredEdge[] = [];
  const dummyChainsByEdgeKey = new Map<string, DummyChainEntry[]>();
  const dummyCenterX = Math.round(DUMMY_CHANNEL_WIDTH / 2);

  for (const union of model.unions) {
    if (union.visibleChildIds.length === 0) {
      continue;
    }
    const sourceUnit = unitByUnionId.get(union.id);
    if (!sourceUnit) {
      continue;
    }
    const portSlot = portsByUnitId.get(sourceUnit.id)?.get(union.id);
    if (!portSlot) {
      continue;
    }
    const sourcePortOffsetX = sourceUnit.memberOffsetX + portSlot.relativeX;
    const sourcePortNorm = portSlot.normalizedOffset;

    for (const childId of union.visibleChildIds) {
      const targetLoc = personLocation.get(childId);
      if (!targetLoc || targetLoc.layerIndex <= sourceUnit.layerIndex) {
        continue;
      }
      const isDirect = union.isDirect && model.directPersonIds.has(childId);
      const span = targetLoc.layerIndex - sourceUnit.layerIndex;

      if (span === 1) {
        edges.push({
          sourceId: sourceUnit.id,
          targetId: targetLoc.unitId,
          sourceLayer: sourceUnit.layerIndex,
          targetLayer: targetLoc.layerIndex,
          sourcePortOffsetX,
          targetPortOffsetX: targetLoc.centerOffsetX,
          sourcePortNorm,
          targetPortNorm: targetLoc.normalizedOffset,
          isInnerSegment: false,
          isDirect,
        });
        continue;
      }

      // Multi-generation span: insert a virtual corridor dummy node in every intermediate layer.
      const chain: DummyChainEntry[] = [];
      let prevId = sourceUnit.id;
      let prevLayer = sourceUnit.layerIndex;
      let prevPortOffsetX = sourcePortOffsetX;
      let prevPortNorm = sourcePortNorm;
      let prevIsDummy = false;

      for (let s = sourceUnit.layerIndex + 1; s < targetLoc.layerIndex; s += 1) {
        const dummyId = `dummy:${union.id}:${childId}:${s}`;
        const dummyItem: LayerDummyItem = {
          kind: 'dummy',
          id: dummyId,
          layerIndex: s,
          width: DUMMY_CHANNEL_WIDTH,
          unionId: union.id,
          childId,
          sourceUnitId: sourceUnit.id,
          targetUnitId: targetLoc.unitId,
        };
        layers[s]?.push(dummyItem);
        chain.push({ layerIndex: s, dummyId });

        edges.push({
          sourceId: prevId,
          targetId: dummyId,
          sourceLayer: prevLayer,
          targetLayer: s,
          sourcePortOffsetX: prevPortOffsetX,
          targetPortOffsetX: dummyCenterX,
          sourcePortNorm: prevPortNorm,
          targetPortNorm: 0,
          isInnerSegment: prevIsDummy,
          isDirect,
        });

        prevId = dummyId;
        prevLayer = s;
        prevPortOffsetX = dummyCenterX;
        prevPortNorm = 0;
        prevIsDummy = true;
      }

      edges.push({
        sourceId: prevId,
        targetId: targetLoc.unitId,
        sourceLayer: prevLayer,
        targetLayer: targetLoc.layerIndex,
        sourcePortOffsetX: prevPortOffsetX,
        targetPortOffsetX: targetLoc.centerOffsetX,
        sourcePortNorm: 0,
        targetPortNorm: targetLoc.normalizedOffset,
        isInnerSegment: false,
        isDirect,
      });

      dummyChainsByEdgeKey.set(makeLayeredEdgeKey(union.id, childId), chain);
    }
  }

  return {
    layers,
    edges,
    dummyChainsByEdgeKey,
    portsByUnitId,
  };
}

interface PortEdgeRef {
  readonly neighborIdx: number;
  readonly neighborPortNorm: number;
  readonly selfPortNorm: number;
}

const CROSSING_EPS = 1e-6;

function sortFloat64Range(arr: Float64Array, start: number, end: number): void {
  for (let i = start + 1; i < end; i += 1) {
    const key = arr[i] as number;
    let j = i - 1;
    while (j >= start && (arr[j] as number) > key) {
      arr[j + 1] = arr[j] as number;
      j -= 1;
    }
    arr[j + 1] = key;
  }
}

function pairCrossingDeltaSorted(
  vals: Float64Array,
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number
): number {
  const aLen = aEnd - aStart;
  const bLen = bEnd - bStart;
  if (aLen === 0 || bLen === 0) {
    return 0;
  }
  if (aLen === 1 && bLen === 1) {
    const a0 = vals[aStart] as number;
    const b0 = vals[bStart] as number;
    if (b0 > a0 + CROSSING_EPS) return 1;
    if (a0 > b0 + CROSSING_EPS) return -1;
    return 0;
  }
  let delta = 0;
  let j1 = bStart;
  let j2 = bStart;
  for (let i = aStart; i < aEnd; i += 1) {
    const a = vals[i] as number;
    while (j1 < bEnd && a > (vals[j1] as number) + CROSSING_EPS) {
      j1 += 1;
    }
    while (j2 < bEnd && (vals[j2] as number) <= a + CROSSING_EPS) {
      j2 += 1;
    }
    delta += bEnd - j2 - (j1 - bStart);
  }
  return delta;
}

function upperBoundFloat64(arr: Float64Array, len: number, target: number): number {
  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((arr[mid] as number) <= target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

interface FenwickScratch {
  edgeCoords: Float64Array;
  sortedCoords: Float64Array;
  uniqueCoords: Float64Array;
  bit: Int32Array;
}

function countBandCrossings(
  row: readonly number[] | undefined,
  downRefs: readonly (readonly PortEdgeRef[])[],
  posInLayer: Int32Array,
  scratch: FenwickScratch
): number {
  if (!row || row.length === 0) {
    return 0;
  }
  const { edgeCoords, sortedCoords, uniqueCoords, bit } = scratch;
  let edgeCount = 0;
  let sourcePortGroups = 0;
  for (let i = 0; i < row.length; i += 1) {
    const ri = row[i] as number;
    const aDown = downRefs[ri];
    if (!aDown || aDown.length === 0) {
      continue;
    }
    let lastPort = Number.NaN;
    for (const ref of aDown) {
      if (Number.isNaN(lastPort) || Math.abs(ref.selfPortNorm - lastPort) > CROSSING_EPS) {
        sourcePortGroups += 1;
        lastPort = ref.selfPortNorm;
      }
      const coord = (posInLayer[ref.neighborIdx] as number) + ref.neighborPortNorm;
      edgeCoords[edgeCount] = coord;
      sortedCoords[edgeCount] = coord;
      edgeCount += 1;
    }
  }
  if (sourcePortGroups <= 1 || edgeCount <= 1) {
    return 0;
  }

  sortedCoords.subarray(0, edgeCount).sort();
  let uniqueLen = 0;
  let prev = Number.NaN;
  for (let i = 0; i < edgeCount; i += 1) {
    const v = sortedCoords[i] as number;
    if (uniqueLen === 0 || v !== prev) {
      uniqueCoords[uniqueLen] = v;
      uniqueLen += 1;
      prev = v;
    }
  }
  if (uniqueLen <= 1) {
    return 0;
  }

  bit.fill(0, 0, uniqueLen + 1);
  let total = 0;
  let cursor = 0;
  let insertedCount = 0;
  for (let i = 0; i < row.length; i += 1) {
    const ri = row[i] as number;
    const aDown = downRefs[ri];
    if (!aDown || aDown.length === 0) {
      continue;
    }
    let groupStart = 0;
    while (groupStart < aDown.length) {
      const groupPort = aDown[groupStart]?.selfPortNorm ?? 0;
      let groupEnd = groupStart + 1;
      while (
        groupEnd < aDown.length &&
        Math.abs((aDown[groupEnd]?.selfPortNorm ?? 0) - groupPort) <= CROSSING_EPS
      ) {
        groupEnd += 1;
      }
      const groupLen = groupEnd - groupStart;
      const end = cursor + groupLen;
      if (insertedCount > 0) {
        for (let e = cursor; e < end; e += 1) {
          const bPos = edgeCoords[e] as number;
          const ub = upperBoundFloat64(uniqueCoords, uniqueLen, bPos + CROSSING_EPS);
          let leqCount = 0;
          for (let k = ub; k > 0; k -= k & -k) {
            leqCount += bit[k] as number;
          }
          total += insertedCount - leqCount;
        }
      }
      for (let e = cursor; e < end; e += 1) {
        const aPos = edgeCoords[e] as number;
        const bitIdx = upperBoundFloat64(uniqueCoords, uniqueLen, aPos);
        for (let k = bitIdx; k <= uniqueLen; k += k & -k) {
          bit[k] = (bit[k] as number) + 1;
        }
      }
      insertedCount += groupLen;
      cursor = end;
      groupStart = groupEnd;
    }
  }
  return total;
}

function computeNodeSpanAtPosNorm(
  candPos: number,
  curDenom: number,
  upNormVals: Float64Array,
  upStart: number,
  upEnd: number,
  downNormVals: Float64Array,
  downStart: number,
  downEnd: number
): number {
  const normSelf = candPos / curDenom;
  let penalty = 0;
  for (let i = upStart; i < upEnd; i += 1) {
    penalty += Math.abs(normSelf - (upNormVals[i] as number));
  }
  for (let i = downStart; i < downEnd; i += 1) {
    penalty += Math.abs(normSelf - (downNormVals[i] as number));
  }
  return penalty;
}

/**
 * Port-aware bidirectional barycenter + O(k^2) incremental 2-sided sifting crossing minimization
 * over the unified unit + multi-generation dummy layered graph, retaining the global best order.
 */
export function minimizeLayeredCrossings(graph: LayeredGraph): LayeredGraph {
  const numLayers = graph.layers.length;
  let totalItems = 0;
  let maxLayerLen = 0;
  for (const layer of graph.layers) {
    totalItems += layer.length;
    if (layer.length > maxLayerLen) {
      maxLayerLen = layer.length;
    }
  }
  if (totalItems <= 1 || graph.edges.length === 0) {
    return graph;
  }

  const allItems: LayerItem[] = [];
  const idToIdx = new Map<string, number>();
  const rowIndicesByLayer: number[][] = [];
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
    rowIndicesByLayer.push(row);
  }

  const upRefs: PortEdgeRef[][] = Array.from({ length: totalItems }, () => []);
  const downRefs: PortEdgeRef[][] = Array.from({ length: totalItems }, () => []);

  let validEdgeCount = 0;
  for (const edge of graph.edges) {
    const srcIdx = idToIdx.get(edge.sourceId);
    const tgtIdx = idToIdx.get(edge.targetId);
    if (srcIdx === undefined || tgtIdx === undefined) {
      continue;
    }
    validEdgeCount += 1;
    downRefs[srcIdx]?.push({
      neighborIdx: tgtIdx,
      neighborPortNorm: edge.targetPortNorm,
      selfPortNorm: edge.sourcePortNorm,
    });
    upRefs[tgtIdx]?.push({
      neighborIdx: srcIdx,
      neighborPortNorm: edge.sourcePortNorm,
      selfPortNorm: edge.targetPortNorm,
    });
  }

  for (let i = 0; i < totalItems; i += 1) {
    const dList = downRefs[i];
    if (dList && dList.length > 1) {
      dList.sort((a, b) => a.selfPortNorm - b.selfPortNorm);
    }
    const uList = upRefs[i];
    if (uList && uList.length > 1) {
      uList.sort((a, b) => a.selfPortNorm - b.selfPortNorm);
    }
  }

  const edgeBufCap = Math.max(1, validEdgeCount);
  const upVals = new Float64Array(edgeBufCap);
  const downVals = new Float64Array(edgeBufCap);
  const upNormVals = new Float64Array(edgeBufCap);
  const downNormVals = new Float64Array(edgeBufCap);
  const upOffsets = new Int32Array(maxLayerLen + 1);
  const downOffsets = new Int32Array(maxLayerLen + 1);
  const localIdxOfNode = new Int32Array(totalItems);
  const dirtyBuf = new Uint8Array(Math.max(1, maxLayerLen));
  const siftSnapshotBuf = new Int32Array(Math.max(1, maxLayerLen));
  const fenwickScratch: FenwickScratch = {
    edgeCoords: new Float64Array(edgeBufCap),
    sortedCoords: new Float64Array(edgeBufCap),
    uniqueCoords: new Float64Array(edgeBufCap),
    bit: new Int32Array(edgeBufCap + 1),
  };

  const prepareLayerNeighbors = (row: readonly number[], curLen: number): void => {
    let upCursor = 0;
    let downCursor = 0;
    for (let i = 0; i < curLen; i += 1) {
      const idx = row[i] as number;
      localIdxOfNode[idx] = i;

      upOffsets[i] = upCursor;
      const uList = upRefs[idx];
      if (uList && uList.length > 0) {
        const start = upCursor;
        for (const ref of uList) {
          upVals[upCursor] = (posInLayer[ref.neighborIdx] as number) + ref.neighborPortNorm;
          upCursor += 1;
        }
        if (upCursor - start > 1) {
          sortFloat64Range(upVals, start, upCursor);
        }
      }

      downOffsets[i] = downCursor;
      const dList = downRefs[idx];
      if (dList && dList.length > 0) {
        const start = downCursor;
        for (const ref of dList) {
          downVals[downCursor] = (posInLayer[ref.neighborIdx] as number) + ref.neighborPortNorm;
          downCursor += 1;
        }
        if (downCursor - start > 1) {
          sortFloat64Range(downVals, start, downCursor);
        }
      }
    }
    upOffsets[curLen] = upCursor;
    downOffsets[curLen] = downCursor;
  };

  const pairDeltaByLocalIdx = (la: number, lb: number): number =>
    pairCrossingDeltaSorted(
      upVals,
      upOffsets[la] as number,
      upOffsets[la + 1] as number,
      upOffsets[lb] as number,
      upOffsets[lb + 1] as number
    ) +
    pairCrossingDeltaSorted(
      downVals,
      downOffsets[la] as number,
      downOffsets[la + 1] as number,
      downOffsets[lb] as number,
      downOffsets[lb + 1] as number
    );

  const byBarycenter = (a: number, b: number): number => {
    const diff = (bary[a] as number) - (bary[b] as number);
    if (Math.abs(diff) > 1e-6) {
      return diff;
    }
    return (posInLayer[a] as number) - (posInLayer[b] as number);
  };

  const refineLayerBarycenter = (
    layerIdx: number,
    refs: readonly (readonly PortEdgeRef[])[],
    adjLayerLen: number
  ): boolean => {
    const row = rowIndicesByLayer[layerIdx];
    if (!row || row.length <= 1) {
      return false;
    }
    const curLen = row.length;
    let outOfOrder = false;
    let prevVal = Number.NEGATIVE_INFINITY;
    const scale = adjLayerLen > 1 ? (adjLayerLen - 1) / (curLen - 1) : 1;

    for (const idx of row) {
      const list = refs[idx] as readonly PortEdgeRef[];
      let val: number;
      if (list.length > 0) {
        let sum = 0;
        for (const ref of list) {
          sum += (posInLayer[ref.neighborIdx] as number) + ref.neighborPortNorm - ref.selfPortNorm;
        }
        val = sum / list.length;
      } else {
        val = (posInLayer[idx] as number) * scale;
      }
      bary[idx] = val;
      if (val < prevVal - 1e-6) {
        outOfOrder = true;
      } else if (val > prevVal) {
        prevVal = val;
      }
    }

    let changed = false;
    if (outOfOrder) {
      row.sort(byBarycenter);
      for (const [r, idx] of row.entries()) {
        if (posInLayer[idx] !== r) {
          posInLayer[idx] = r;
          changed = true;
        }
      }
    }
    return changed;
  };

  const greedySwitchLayer = (layerIdx: number): boolean => {
    const row = rowIndicesByLayer[layerIdx];
    if (!row || row.length <= 1) {
      return false;
    }
    const curLen = row.length;
    prepareLayerNeighbors(row, curLen);
    const pairCount = curLen - 1;
    dirtyBuf.fill(1, 0, pairCount);

    let changed = false;
    let swapped = true;
    while (swapped) {
      swapped = false;
      for (let r = 0; r < pairCount; r += 1) {
        if (dirtyBuf[r] === 0) {
          continue;
        }
        dirtyBuf[r] = 0;
        const a = row[r] as number;
        const b = row[r + 1] as number;
        const la = localIdxOfNode[a] as number;
        const lb = localIdxOfNode[b] as number;
        if (pairDeltaByLocalIdx(la, lb) < 0) {
          row[r] = b;
          row[r + 1] = a;
          posInLayer[b] = r;
          posInLayer[a] = r + 1;
          if (r > 0) {
            dirtyBuf[r - 1] = 1;
          }
          if (r + 1 < pairCount) {
            dirtyBuf[r + 1] = 1;
          }
          swapped = true;
          changed = true;
        }
      }
    }
    return changed;
  };

  // O(k^2) incremental 2-sided sifting: sweeps each item across all slots tracking delta crossings in O(1) per swap.
  const crossAtPosBuf = new Int32Array(Math.max(64, maxLayerLen));
  let deltaMatrixBuf = new Int32Array(0);
  const siftLayerIncremental = (layerIdx: number): boolean => {
    const row = rowIndicesByLayer[layerIdx];
    if (!row || row.length <= 2) {
      return false;
    }
    const curLen = row.length;
    prepareLayerNeighbors(row, curLen);
    const upTotal = upOffsets[curLen] as number;
    const downTotal = downOffsets[curLen] as number;
    if (upTotal === 0 && downTotal === 0) {
      return false;
    }

    const matrixSize = curLen * curLen;
    if (deltaMatrixBuf.length < matrixSize) {
      deltaMatrixBuf = new Int32Array(matrixSize);
    } else {
      deltaMatrixBuf.fill(0, 0, matrixSize);
    }

    const upLen = layerIdx > 0 ? (rowIndicesByLayer[layerIdx - 1]?.length ?? 0) : 0;
    const downLen = layerIdx < numLayers - 1 ? (rowIndicesByLayer[layerIdx + 1]?.length ?? 0) : 0;
    if (upTotal > 0) {
      if (upLen <= 1) {
        upNormVals.fill(0.5, 0, upTotal);
      } else {
        const upDenom = upLen - 1;
        for (let k = 0; k < upTotal; k += 1) {
          upNormVals[k] = (upVals[k] as number) / upDenom;
        }
      }
    }
    if (downTotal > 0) {
      if (downLen <= 1) {
        downNormVals.fill(0.5, 0, downTotal);
      } else {
        const downDenom = downLen - 1;
        for (let k = 0; k < downTotal; k += 1) {
          downNormVals[k] = (downVals[k] as number) / downDenom;
        }
      }
    }

    for (let i = 0; i < curLen; i += 1) {
      const iUpStart = upOffsets[i] as number;
      const iUpEnd = upOffsets[i + 1] as number;
      const iDownStart = downOffsets[i] as number;
      const iDownEnd = downOffsets[i + 1] as number;
      const iHasUp = iUpEnd > iUpStart;
      const iHasDown = iDownEnd > iDownStart;
      if (!iHasUp && !iHasDown) {
        continue;
      }
      const iRowBase = i * curLen;
      for (let j = i + 1; j < curLen; j += 1) {
        let d = 0;
        if (iHasUp) {
          const jUpStart = upOffsets[j] as number;
          const jUpEnd = upOffsets[j + 1] as number;
          if (jUpEnd > jUpStart) {
            d += pairCrossingDeltaSorted(upVals, iUpStart, iUpEnd, jUpStart, jUpEnd);
          }
        }
        if (iHasDown) {
          const jDownStart = downOffsets[j] as number;
          const jDownEnd = downOffsets[j + 1] as number;
          if (jDownEnd > jDownStart) {
            d += pairCrossingDeltaSorted(downVals, iDownStart, iDownEnd, jDownStart, jDownEnd);
          }
        }
        if (d !== 0) {
          deltaMatrixBuf[iRowBase + j] = d;
          deltaMatrixBuf[j * curLen + i] = -d;
        }
      }
    }

    for (let r = 0; r < curLen; r += 1) {
      siftSnapshotBuf[r] = row[r] as number;
    }
    const curDenom = curLen - 1;
    let changed = false;

    for (let lx = 0; lx < curLen; lx += 1) {
      const xUpStart = upOffsets[lx] as number;
      const xUpEnd = upOffsets[lx + 1] as number;
      const xDownStart = downOffsets[lx] as number;
      const xDownEnd = downOffsets[lx + 1] as number;
      if (xUpStart === xUpEnd && xDownStart === xDownEnd) {
        continue;
      }
      const x = siftSnapshotBuf[lx] as number;
      const origPos = posInLayer[x] as number;

      let relCross = 0;
      let origRelCross = 0;
      crossAtPosBuf[0] = 0;
      let slot = 0;
      const lxRowBase = lx * curLen;
      for (let r = 0; r < curLen; r += 1) {
        if (r === origPos) {
          continue;
        }
        const y = row[r] as number;
        const ly = localIdxOfNode[y] as number;
        relCross += deltaMatrixBuf[lxRowBase + ly] as number;
        slot += 1;
        crossAtPosBuf[slot] = relCross;
        if (slot === origPos) {
          origRelCross = relCross;
        }
      }

      let bestPos = origPos;
      let bestCross = origRelCross;
      let bestSpan = 0;
      let bestSpanValid = false;

      for (let candPos = 0; candPos < curLen; candPos += 1) {
        if (candPos === origPos) {
          continue;
        }
        const candCross = crossAtPosBuf[candPos] as number;
        if (candCross < bestCross) {
          bestCross = candCross;
          bestPos = candPos;
          bestSpanValid = false;
        } else if (candCross === bestCross) {
          if (!bestSpanValid) {
            bestSpan = computeNodeSpanAtPosNorm(
              bestPos,
              curDenom,
              upNormVals,
              xUpStart,
              xUpEnd,
              downNormVals,
              xDownStart,
              xDownEnd
            );
            bestSpanValid = true;
          }
          const candSpan = computeNodeSpanAtPosNorm(
            candPos,
            curDenom,
            upNormVals,
            xUpStart,
            xUpEnd,
            downNormVals,
            xDownStart,
            xDownEnd
          );
          if (candSpan < bestSpan - 1e-4) {
            bestSpan = candSpan;
            bestPos = candPos;
          }
        }
      }

      if (bestPos !== origPos) {
        if (bestPos < origPos) {
          for (let r = origPos; r > bestPos; r -= 1) {
            const moved = row[r - 1] as number;
            row[r] = moved;
            posInLayer[moved] = r;
          }
        } else {
          for (let r = origPos; r < bestPos; r += 1) {
            const moved = row[r + 1] as number;
            row[r] = moved;
            posInLayer[moved] = r;
          }
        }
        row[bestPos] = x;
        posInLayer[x] = bestPos;
        changed = true;
      }
    }
    return changed;
  };

  const bandCount = Math.max(0, numLayers - 1);
  const bandCrossings = new Int32Array(bandCount);
  const bandDirty = new Uint8Array(bandCount);

  const computeTotalCrossings = (): number => {
    let sum = 0;
    for (let l = 0; l < bandCount; l += 1) {
      sum += countBandCrossings(rowIndicesByLayer[l], downRefs, posInLayer, fenwickScratch);
    }
    return sum;
  };

  const computeTotalNormalizedEdgeSpan = (): number => {
    let span = 0;
    for (let l = 0; l < bandCount; l += 1) {
      const row = rowIndicesByLayer[l];
      const nextRow = rowIndicesByLayer[l + 1];
      if (!row || !nextRow || row.length === 0 || nextRow.length === 0) continue;
      const srcDenom = Math.max(1, row.length - 1);
      const tgtDenom = Math.max(1, nextRow.length - 1);
      for (const srcIdx of row) {
        const dList = downRefs[srcIdx];
        if (!dList || dList.length === 0) continue;
        const srcPos = posInLayer[srcIdx] as number;
        for (const ref of dList) {
          const tgtPos = posInLayer[ref.neighborIdx] as number;
          const sNorm = row.length === 1 ? 0.5 : (srcPos + ref.selfPortNorm) / srcDenom;
          const tNorm = nextRow.length === 1 ? 0.5 : (tgtPos + ref.neighborPortNorm) / tgtDenom;
          span += Math.abs(sNorm - tNorm);
        }
      }
    }
    return span;
  };

  const applySnapshot = (snapRows: readonly Int32Array[]): void => {
    for (let l = 0; l < numLayers; l += 1) {
      const row = rowIndicesByLayer[l];
      const snap = snapRows[l];
      if (!row || !snap) continue;
      for (let r = 0; r < snap.length; r += 1) {
        const idx = snap[r] as number;
        row[r] = idx;
        posInLayer[idx] = r;
      }
    }
  };

  const cloneCurrentRows = (): Int32Array[] => rowIndicesByLayer.map((row) => Int32Array.from(row));

  const siftParentWithLeaves = (layerIdx: number): boolean => {
    const row = rowIndicesByLayer[layerIdx];
    const nextRow = rowIndicesByLayer[layerIdx + 1];
    if (
      !row ||
      !nextRow ||
      row.length <= 1 ||
      nextRow.length <= 1 ||
      row.length > 32 ||
      nextRow.length > 48
    ) {
      return false;
    }
    const localBandCrossings = (): number => {
      let c = countBandCrossings(row, downRefs, posInLayer, fenwickScratch);
      if (layerIdx > 0) {
        c += countBandCrossings(rowIndicesByLayer[layerIdx - 1], downRefs, posInLayer, fenwickScratch);
      }
      if (layerIdx + 1 < bandCount) {
        c += countBandCrossings(nextRow, downRefs, posInLayer, fenwickScratch);
      }
      return c;
    };
    if (localBandCrossings() === 0) {
      return false;
    }
    const curLen = row.length;
    const nextLen = nextRow.length;
    let improvedAny = false;
    const snapshotOrder = Int32Array.from(row);

    const localSpan = (): number => {
      let s = 0;
      const curDenom = Math.max(1, curLen - 1);
      const nextDenom = Math.max(1, nextLen - 1);
      for (const idx of row) {
        const p = posInLayer[idx] as number;
        const dList = downRefs[idx];
        if (dList) {
          for (const ref of dList) {
            const tp = posInLayer[ref.neighborIdx] as number;
            s += Math.abs((p + ref.selfPortNorm) / curDenom - (tp + ref.neighborPortNorm) / nextDenom);
          }
        }
      }
      if (layerIdx > 0) {
        const prevRow = rowIndicesByLayer[layerIdx - 1];
        const prevDenom = Math.max(1, (prevRow?.length ?? 1) - 1);
        for (const idx of row) {
          const p = posInLayer[idx] as number;
          const uList = upRefs[idx];
          if (uList) {
            for (const ref of uList) {
              const upPos = posInLayer[ref.neighborIdx] as number;
              s += Math.abs(
                (p + ref.selfPortNorm) / curDenom -
                  ((prevRow?.length ?? 1) === 1 ? 0.5 : (upPos + ref.neighborPortNorm) / prevDenom)
              );
            }
          }
        }
      }
      return s;
    };

    for (let sIdx = 0; sIdx < curLen; sIdx += 1) {
      const nodeIdx = snapshotOrder[sIdx] as number;
      const dList = downRefs[nodeIdx];
      if (!dList || dList.length === 0) {
        continue;
      }
      let hasChildOnNext = false;
      for (const ref of dList) {
        const childUps = upRefs[ref.neighborIdx];
        if (childUps && childUps.every((u) => u.neighborIdx === nodeIdx)) {
          hasChildOnNext = true;
          break;
        }
      }
      if (!hasChildOnNext) {
        continue;
      }

      const savedRow = Int32Array.from(row);
      const savedNext = Int32Array.from(nextRow);
      const origPos = posInLayer[nodeIdx] as number;
      let bestCross = localBandCrossings();
      let bestLocalSpan = localSpan();
      let bestRow: Int32Array | null = null;
      let bestNext: Int32Array | null = null;

      for (let candPos = 0; candPos < curLen; candPos += 1) {
        if (candPos === origPos) {
          continue;
        }
        for (let r = 0; r < curLen; r += 1) {
          const v = savedRow[r] as number;
          row[r] = v;
          posInLayer[v] = r;
        }
        for (let r = 0; r < nextLen; r += 1) {
          const v = savedNext[r] as number;
          nextRow[r] = v;
          posInLayer[v] = r;
        }
        if (candPos < origPos) {
          for (let r = origPos; r > candPos; r -= 1) {
            const moved = row[r - 1] as number;
            row[r] = moved;
            posInLayer[moved] = r;
          }
        } else {
          for (let r = origPos; r < candPos; r += 1) {
            const moved = row[r + 1] as number;
            row[r] = moved;
            posInLayer[moved] = r;
          }
        }
        row[candPos] = nodeIdx;
        posInLayer[nodeIdx] = candPos;

        refineLayerBarycenter(layerIdx + 1, upRefs, curLen);
        greedySwitchLayer(layerIdx + 1);
        const candCross = localBandCrossings();
        if (candCross < bestCross) {
          bestCross = candCross;
          bestLocalSpan = localSpan();
          bestRow = Int32Array.from(row);
          bestNext = Int32Array.from(nextRow);
        } else if (candCross === bestCross) {
          const candSpan = localSpan();
          if (candSpan < bestLocalSpan - 1e-4) {
            bestLocalSpan = candSpan;
            bestRow = Int32Array.from(row);
            bestNext = Int32Array.from(nextRow);
          }
        }
      }

      if (bestRow && bestNext) {
        for (let r = 0; r < curLen; r += 1) {
          const v = bestRow[r] as number;
          row[r] = v;
          posInLayer[v] = r;
        }
        for (let r = 0; r < nextLen; r += 1) {
          const v = bestNext[r] as number;
          nextRow[r] = v;
          posInLayer[v] = r;
        }
        improvedAny = true;
      } else {
        for (let r = 0; r < curLen; r += 1) {
          const v = savedRow[r] as number;
          row[r] = v;
          posInLayer[v] = r;
        }
        for (let r = 0; r < nextLen; r += 1) {
          const v = savedNext[r] as number;
          nextRow[r] = v;
          posInLayer[v] = r;
        }
      }
    }
    return improvedAny;
  };

  const runOptimizationFromCurrent = (): {
    readonly snapshot: Int32Array[];
    readonly crossings: number;
    readonly span: number;
  } => {
    let currentTotalCrossings = 0;
    bandDirty.fill(0);
    for (let l = 0; l < bandCount; l += 1) {
      const c = countBandCrossings(rowIndicesByLayer[l], downRefs, posInLayer, fenwickScratch);
      bandCrossings[l] = c;
      currentTotalCrossings += c;
    }

    let bestCrossings = currentTotalCrossings;
    let bestSnapshot = cloneCurrentRows();

    const copyCurrentToBestSnapshot = (): void => {
      for (let l = 0; l < numLayers; l += 1) {
        const row = rowIndicesByLayer[l];
        const snap = bestSnapshot[l];
        if (!row || !snap) continue;
        for (let r = 0; r < row.length; r += 1) {
          snap[r] = row[r] as number;
        }
      }
    };

    const markLayerDirty = (l: number): void => {
      if (l > 0) {
        bandDirty[l - 1] = 1;
      }
      if (l < bandCount) {
        bandDirty[l] = 1;
      }
    };

    const maybeRecordBest = (): void => {
      for (let l = 0; l < bandCount; l += 1) {
        if (bandDirty[l] === 1) {
          bandDirty[l] = 0;
          const next = countBandCrossings(rowIndicesByLayer[l], downRefs, posInLayer, fenwickScratch);
          currentTotalCrossings += next - (bandCrossings[l] as number);
          bandCrossings[l] = next;
        }
      }
      if (currentTotalCrossings <= bestCrossings) {
        bestCrossings = currentTotalCrossings;
        copyCurrentToBestSnapshot();
      }
    };

    for (let sweep = 0; sweep < 4; sweep += 1) {
      let downChanged = false;
      for (let l = 1; l < numLayers; l += 1) {
        let layerChanged = false;
        if (refineLayerBarycenter(l, upRefs, rowIndicesByLayer[l - 1]?.length ?? 0)) {
          layerChanged = true;
        }
        if (greedySwitchLayer(l)) {
          layerChanged = true;
        }
        if (layerChanged) {
          markLayerDirty(l);
          downChanged = true;
        }
      }
      if (downChanged) {
        maybeRecordBest();
      }

      let upChanged = false;
      for (let l = numLayers - 2; l >= 0; l -= 1) {
        let layerChanged = false;
        if (refineLayerBarycenter(l, downRefs, rowIndicesByLayer[l + 1]?.length ?? 0)) {
          layerChanged = true;
        }
        if (greedySwitchLayer(l)) {
          layerChanged = true;
        }
        if (layerChanged) {
          markLayerDirty(l);
          upChanged = true;
        }
      }
      if (upChanged) {
        maybeRecordBest();
      }

      if (!downChanged && !upChanged) {
        break;
      }
    }

    applySnapshot(bestSnapshot);

    const siftDirty = new Uint8Array(numLayers);
    for (let l = 0; l < numLayers; l += 1) {
      if (siftLayerIncremental(l)) {
        siftDirty[l] = 1;
        if (l > 0) siftDirty[l - 1] = 1;
        if (l + 1 < numLayers) siftDirty[l + 1] = 1;
      }
    }
    for (let l = numLayers - 1; l >= 0; l -= 1) {
      if (siftDirty[l] === 0) continue;
      if (siftLayerIncremental(l) && l > 0) {
        siftDirty[l - 1] = 1;
      }
    }

    // Joint parent + exclusive-leaf-cluster sifting breaks single-layer local deadlocks when crossings remain.
    if (computeTotalCrossings() > 0) {
      for (let pass = 0; pass < 2; pass += 1) {
        let jointChanged = false;
        for (let l = 0; l < numLayers - 1; l += 1) {
          if (siftParentWithLeaves(l)) {
            jointChanged = true;
            if (l > 0) siftLayerIncremental(l - 1);
            siftLayerIncremental(l);
            siftLayerIncremental(l + 1);
          }
        }
        if (!jointChanged || computeTotalCrossings() === 0) {
          break;
        }
      }
    }

    const finalCrossings = computeTotalCrossings();
    const finalSpan = computeTotalNormalizedEdgeSpan();
    if (finalCrossings > bestCrossings) {
      applySnapshot(bestSnapshot);
      return {
        snapshot: bestSnapshot,
        crossings: bestCrossings,
        span: computeTotalNormalizedEdgeSpan(),
      };
    }
    bestSnapshot = cloneCurrentRows();
    return { snapshot: bestSnapshot, crossings: finalCrossings, span: finalSpan };
  };

  const buildSubtreeSeed = (direction: 'top-down' | 'bottom-up', reverseOrder: boolean): Int32Array[] => {
    const visited = new Uint8Array(totalItems);
    const seededRows: number[][] = Array.from({ length: numLayers }, () => []);
    const itemLayer = new Int32Array(totalItems);
    for (let l = 0; l < numLayers; l += 1) {
      const row = rowIndicesByLayer[l];
      if (!row) continue;
      for (const idx of row) {
        itemLayer[idx] = l;
      }
    }

    const visit = (idx: number): void => {
      if (visited[idx] === 1) return;
      visited[idx] = 1;
      seededRows[itemLayer[idx] as number]?.push(idx);
      const primary = direction === 'top-down' ? downRefs[idx] : upRefs[idx];
      if (primary) {
        if (reverseOrder && direction === 'bottom-up') {
          for (let k = primary.length - 1; k >= 0; k -= 1) {
            const ref = primary[k];
            if (ref) visit(ref.neighborIdx);
          }
        } else {
          for (const ref of primary) {
            visit(ref.neighborIdx);
          }
        }
      }
      const secondary = direction === 'top-down' ? upRefs[idx] : downRefs[idx];
      if (secondary) {
        if (reverseOrder && direction === 'top-down') {
          for (let k = secondary.length - 1; k >= 0; k -= 1) {
            const ref = secondary[k];
            if (ref) visit(ref.neighborIdx);
          }
        } else {
          for (const ref of secondary) {
            visit(ref.neighborIdx);
          }
        }
      }
    };

    const visitRow = (row: readonly number[] | undefined): void => {
      if (!row) return;
      if (reverseOrder) {
        for (let r = row.length - 1; r >= 0; r -= 1) {
          visit(row[r] as number);
        }
      } else {
        for (const idx of row) {
          visit(idx);
        }
      }
    };

    if (direction === 'top-down') {
      for (let l = 0; l < numLayers; l += 1) {
        visitRow(rowIndicesByLayer[l]);
      }
    } else {
      for (let l = numLayers - 1; l >= 0; l -= 1) {
        visitRow(rowIndicesByLayer[l]);
      }
    }

    return seededRows.map((row) => Int32Array.from(row));
  };

  // Evaluate chronological seed first; only explore connected-subtree DFS restarts when crossings remain.
  let winner = runOptimizationFromCurrent();
  if (winner.crossings > 0) {
    const seeds = [
      buildSubtreeSeed('top-down', false),
      buildSubtreeSeed('bottom-up', false),
      buildSubtreeSeed('top-down', true),
      buildSubtreeSeed('bottom-up', true),
    ];
    for (const seed of seeds) {
      applySnapshot(seed);
      const candidate = runOptimizationFromCurrent();
      if (
        candidate.crossings < winner.crossings ||
        (candidate.crossings === winner.crossings && candidate.span < winner.span - 1e-4)
      ) {
        winner = candidate;
      }
      if (winner.crossings === 0) {
        break;
      }
    }
  }
  applySnapshot(winner.snapshot);

  const orderedLayers: LayerItem[][] = rowIndicesByLayer.map((row) => {
    const out: LayerItem[] = [];
    for (const idx of row) {
      const item = allItems[idx];
      if (item) {
        out.push(item);
      }
    }
    return out;
  });

  return {
    layers: orderedLayers,
    edges: graph.edges,
    dummyChainsByEdgeKey: graph.dummyChainsByEdgeKey,
    portsByUnitId: graph.portsByUnitId,
  };
}

/**
 * Orients 2-person couples `[A, B]` toward their respective upper parent positions in an ordered
 * layered graph so incoming parent edges do not cross above a couple card pair.
 * Returns a new model view (without mutating the input) and whether any couple flipped.
 */
export function orientCouplesTowardParents(
  model: ArchivalTreeModel,
  orderedGraph: LayeredGraph
): { readonly model: ArchivalTreeModel; readonly flippedCount: number } {
  const posById = new Map<string, number>();
  const layerLenById = new Map<string, number>();
  for (const layer of orderedGraph.layers) {
    for (let r = 0; r < layer.length; r += 1) {
      const item = layer[r] as LayerItem;
      posById.set(item.id, r);
      layerLenById.set(item.id, layer.length);
    }
  }

  const incomingByUnitId = new Map<
    string,
    { leftSum: number; leftCount: number; rightSum: number; rightCount: number }
  >();
  for (const edge of orderedGraph.edges) {
    const srcPos = posById.get(edge.sourceId);
    if (srcPos === undefined || Math.abs(edge.targetPortNorm) < CROSSING_EPS) {
      continue;
    }
    const srcLen = layerLenById.get(edge.sourceId) as number;
    const srcCoord = srcPos + edge.sourcePortNorm;
    const srcNorm = srcLen <= 1 ? 0.5 : srcCoord / (srcLen - 1);
    let rec = incomingByUnitId.get(edge.targetId);
    if (!rec) {
      rec = { leftSum: 0, leftCount: 0, rightSum: 0, rightCount: 0 };
      incomingByUnitId.set(edge.targetId, rec);
    }
    if (edge.targetPortNorm < 0) {
      rec.leftSum += srcNorm;
      rec.leftCount += 1;
    } else {
      rec.rightSum += srcNorm;
      rec.rightCount += 1;
    }
  }

  let flippedCount = 0;
  const flippedUnitsById = new Map<string, TreeFamilyUnit>();

  for (const layer of orderedGraph.layers) {
    const layerLen = layer.length;
    for (let r = 0; r < layerLen; r += 1) {
      const item = layer[r] as LayerItem;
      if (item.kind !== 'unit') continue;
      const unit = item.unit;
      if (unit.orderedMemberIds.length !== 2 || unit.unionIds.length > 1) {
        continue;
      }
      const inc = incomingByUnitId.get(unit.id);
      if (!inc) continue;
      let shouldFlip = false;
      if (inc.leftCount > 0 && inc.rightCount > 0) {
        shouldFlip = inc.leftSum / inc.leftCount > inc.rightSum / inc.rightCount + CROSSING_EPS;
      } else if (layerLen > 1) {
        const unitNorm = r / (layerLen - 1);
        shouldFlip =
          inc.leftCount > 0
            ? inc.leftSum / inc.leftCount > unitNorm + 0.08
            : inc.rightSum / inc.rightCount < unitNorm - 0.08;
      }
      if (shouldFlip) {
        const [a, b] = unit.orderedMemberIds as [string, string];
        flippedUnitsById.set(unit.id, {
          ...unit,
          orderedMemberIds: [b, a],
        });
        flippedCount += 1;
      }
    }
  }

  if (flippedCount === 0) {
    return { model, flippedCount: 0 };
  }

  const nextUnitsById = new Map(model.unitsById);
  for (const [id, unit] of flippedUnitsById.entries()) {
    nextUnitsById.set(id, unit);
  }
  const nextGenerations = model.generations.map((gen) => ({
    ...gen,
    units: gen.units.map((u) => flippedUnitsById.get(u.id) ?? u),
  }));

  return {
    model: {
      ...model,
      generations: nextGenerations,
      unitsById: nextUnitsById,
    },
    flippedCount,
  };
}
