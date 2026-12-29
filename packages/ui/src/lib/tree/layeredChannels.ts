import { resolveSingleUnitUnionPort, resolveUnitUnionPorts, type UnionPortSlot } from './layeredPorts.js';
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
  readonly portByUnionId?: ReadonlyMap<string, UnionPortSlot> | undefined;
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

const EMPTY_PORT_MAP: ReadonlyMap<string, UnionPortSlot> = new Map();

function buildLayeredGraphCore(
  model: ArchivalTreeModel,
  computeFootprint: (
    model: ArchivalTreeModel,
    unit: TreeFamilyUnit,
    ports: ReadonlyMap<string, UnionPortSlot>
  ) => UnitFootprintSize,
  includePerUnitPortMaps: boolean
): LayeredGraph {
  const numLayers = model.generations.length;
  const layers: LayerItem[][] = new Array(numLayers);
  const portsByUnitId = new Map<string, ReadonlyMap<string, UnionPortSlot>>();
  const portByUnionId = new Map<string, UnionPortSlot>();
  const unitByUnionId = new Map<string, LayerUnitItem>();
  const personLocation = new Map<string, PersonUnitLocation>();
  const cardStride = ARCHIVAL_NODE_W + ARCHIVAL_SPOUSE_GAP;

  for (let gSlot = 0; gSlot < numLayers; gSlot += 1) {
    const gen = model.generations[gSlot] as ArchivalTreeModel['generations'][number];
    const units = gen.units;
    const unitCount = units.length;
    const layer: LayerItem[] = new Array(unitCount);
    for (let uIdx = 0; uIdx < unitCount; uIdx += 1) {
      const unit = units[uIdx] as TreeFamilyUnit;
      const uUnionIds = unit.unionIds;
      let footprintPorts: ReadonlyMap<string, UnionPortSlot>;
      if (uUnionIds.length === 0) {
        footprintPorts = EMPTY_PORT_MAP;
        if (includePerUnitPortMaps) {
          portsByUnitId.set(unit.id, EMPTY_PORT_MAP);
        }
      } else if (uUnionIds.length === 1) {
        const single = resolveSingleUnitUnionPort(model, unit);
        if (single) {
          portByUnionId.set(single.unionId, single);
          if (includePerUnitPortMaps) {
            const m = new Map<string, UnionPortSlot>();
            m.set(single.unionId, single);
            portsByUnitId.set(unit.id, m);
            footprintPorts = m;
          } else {
            footprintPorts = portByUnionId;
          }
        } else {
          footprintPorts = EMPTY_PORT_MAP;
          if (includePerUnitPortMaps) {
            portsByUnitId.set(unit.id, EMPTY_PORT_MAP);
          }
        }
      } else {
        const portSlots = resolveUnitUnionPorts(model, unit);
        if (portSlots.length === 0) {
          footprintPorts = EMPTY_PORT_MAP;
          if (includePerUnitPortMaps) {
            portsByUnitId.set(unit.id, EMPTY_PORT_MAP);
          }
        } else if (includePerUnitPortMaps) {
          const mutableMap = new Map<string, UnionPortSlot>();
          for (let p = 0; p < portSlots.length; p += 1) {
            const slot = portSlots[p] as UnionPortSlot;
            mutableMap.set(slot.unionId, slot);
            portByUnionId.set(slot.unionId, slot);
          }
          portsByUnitId.set(unit.id, mutableMap);
          footprintPorts = mutableMap;
        } else {
          for (let p = 0; p < portSlots.length; p += 1) {
            const slot = portSlots[p] as UnionPortSlot;
            portByUnionId.set(slot.unionId, slot);
          }
          footprintPorts = portByUnionId;
        }
      }

      const footprint = computeFootprint(model, unit, footprintPorts);
      const item: LayerUnitItem = {
        kind: 'unit',
        id: unit.id,
        layerIndex: gSlot,
        unit,
        width: footprint.width,
        memberOffsetX: footprint.memberOffsetX,
      };
      layer[uIdx] = item;

      for (let k = 0; k < uUnionIds.length; k += 1) {
        unitByUnionId.set(uUnionIds[k] as string, item);
      }

      const memberIds = unit.orderedMemberIds;
      const memberCount = memberIds.length;
      const memberScale = memberCount <= 1 ? 0 : 0.6 / (memberCount - 1);
      for (let m = 0; m < memberCount; m += 1) {
        const pid = memberIds[m] as string;
        const centerOffsetX = Math.round(footprint.memberOffsetX + m * cardStride + ARCHIVAL_NODE_W / 2);
        const normalizedOffset = memberCount <= 1 ? 0 : m * memberScale - 0.3;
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

  const unions = model.unions;
  for (let uIdx = 0; uIdx < unions.length; uIdx += 1) {
    const union = unions[uIdx] as ArchivalTreeModel['unions'][number];
    const visibleChildren = union.visibleChildIds;
    if (visibleChildren.length === 0) {
      continue;
    }
    const sourceUnit = unitByUnionId.get(union.id);
    if (!sourceUnit) {
      continue;
    }
    const portSlot = portByUnionId.get(union.id);
    if (!portSlot) {
      continue;
    }
    const sourcePortOffsetX = sourceUnit.memberOffsetX + portSlot.relativeX;
    const sourcePortNorm = portSlot.normalizedOffset;

    for (let cIdx = 0; cIdx < visibleChildren.length; cIdx += 1) {
      const childId = visibleChildren[cIdx] as string;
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
    portByUnionId,
  };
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
  return buildLayeredGraphCore(model, computeFootprint, true);
}

/**
 * Internal layout-pipeline entry point that populates only the flat `portByUnionId` map,
 * skipping per-unit nested Map allocations when callers only resolve ports by union ID.
 */
export function buildLayeredGraphForLayout(
  model: ArchivalTreeModel,
  computeFootprint: (
    model: ArchivalTreeModel,
    unit: TreeFamilyUnit,
    ports: ReadonlyMap<string, UnionPortSlot>
  ) => UnitFootprintSize
): LayeredGraph {
  return buildLayeredGraphCore(model, computeFootprint, false);
}

interface CsrPortAdj {
  readonly start: Int32Array;
  readonly nbr: Int32Array;
  readonly nbrPort: Float64Array;
  readonly selfPort: Float64Array;
}

function sortCsrSlicesBySelfPort(adj: CsrPortAdj, nodeCount: number): void {
  const { start, nbr, nbrPort, selfPort } = adj;
  for (let i = 0; i < nodeCount; i += 1) {
    const s = start[i] as number;
    const e = start[i + 1] as number;
    if (e - s <= 1) continue;
    for (let k = s + 1; k < e; k += 1) {
      const kSelf = selfPort[k] as number;
      const kNbr = nbr[k] as number;
      const kNbrPort = nbrPort[k] as number;
      let j = k - 1;
      while (j >= s && (selfPort[j] as number) > kSelf) {
        selfPort[j + 1] = selfPort[j] as number;
        nbr[j + 1] = nbr[j] as number;
        nbrPort[j + 1] = nbrPort[j] as number;
        j -= 1;
      }
      selfPort[j + 1] = kSelf;
      nbr[j + 1] = kNbr;
      nbrPort[j + 1] = kNbrPort;
    }
  }
}

interface CsrBuildScratch {
  nodeCap: number;
  edgeCap: number;
  tmpSrc: Int32Array;
  tmpTgt: Int32Array;
  tmpSrcPort: Float64Array;
  tmpTgtPort: Float64Array;
  downStart: Int32Array;
  upStart: Int32Array;
  downCursor: Int32Array;
  upCursor: Int32Array;
  downNbr: Int32Array;
  downNbrPort: Float64Array;
  downSelfPort: Float64Array;
  upNbr: Int32Array;
  upNbrPort: Float64Array;
  upSelfPort: Float64Array;
}

let pooledCsrScratch: CsrBuildScratch | null = null;

function acquireCsrScratch(nodeCount: number, rawEdgeCount: number): CsrBuildScratch {
  if (pooledCsrScratch && pooledCsrScratch.nodeCap >= nodeCount && pooledCsrScratch.edgeCap >= rawEdgeCount) {
    return pooledCsrScratch;
  }
  const nodeCap = nodeCount <= OPT_POOL_MAX_ITEMS ? Math.max(128, nodeCount) : nodeCount;
  const edgeCap = rawEdgeCount <= OPT_POOL_MAX_EDGES ? Math.max(256, rawEdgeCount) : rawEdgeCount;
  const s: CsrBuildScratch = {
    nodeCap,
    edgeCap,
    tmpSrc: new Int32Array(edgeCap),
    tmpTgt: new Int32Array(edgeCap),
    tmpSrcPort: new Float64Array(edgeCap),
    tmpTgtPort: new Float64Array(edgeCap),
    downStart: new Int32Array(nodeCap + 1),
    upStart: new Int32Array(nodeCap + 1),
    downCursor: new Int32Array(nodeCap),
    upCursor: new Int32Array(nodeCap),
    downNbr: new Int32Array(edgeCap),
    downNbrPort: new Float64Array(edgeCap),
    downSelfPort: new Float64Array(edgeCap),
    upNbr: new Int32Array(edgeCap),
    upNbrPort: new Float64Array(edgeCap),
    upSelfPort: new Float64Array(edgeCap),
  };
  if (nodeCap <= OPT_POOL_MAX_ITEMS && edgeCap <= OPT_POOL_MAX_EDGES) {
    pooledCsrScratch = s;
  }
  return s;
}

function buildCsrPortAdjacency(
  edges: readonly LayeredEdge[],
  idToIdx: ReadonlyMap<string, number>,
  nodeCount: number,
  sortBySelfPort: boolean,
  layerFilter?: { readonly numLayers: number; readonly isAffectedLayer: Uint8Array }
): {
  readonly upAdj: CsrPortAdj;
  readonly downAdj: CsrPortAdj;
  readonly validEdgeCount: number;
  readonly allPortsBounded: boolean;
} {
  const rawLen = edges.length;
  const s = acquireCsrScratch(nodeCount, rawLen);
  const {
    tmpSrc,
    tmpTgt,
    tmpSrcPort,
    tmpTgtPort,
    downStart,
    upStart,
    downCursor,
    upCursor,
    downNbr,
    downNbrPort,
    downSelfPort,
    upNbr,
    upNbrPort,
    upSelfPort,
  } = s;
  downStart.fill(0, 0, nodeCount + 1);
  upStart.fill(0, 0, nodeCount + 1);

  let validEdgeCount = 0;
  let allPortsBounded = true;
  for (let e = 0; e < rawLen; e += 1) {
    const edge = edges[e] as LayeredEdge;
    if (
      layerFilter &&
      (edge.sourceLayer < 0 ||
        edge.sourceLayer >= layerFilter.numLayers ||
        edge.targetLayer < 0 ||
        edge.targetLayer >= layerFilter.numLayers ||
        (layerFilter.isAffectedLayer[edge.sourceLayer] === 0 &&
          layerFilter.isAffectedLayer[edge.targetLayer] === 0))
    ) {
      continue;
    }
    const srcIdx = idToIdx.get(edge.sourceId);
    const tgtIdx = idToIdx.get(edge.targetId);
    if (srcIdx === undefined || tgtIdx === undefined) {
      continue;
    }
    const sp = edge.sourcePortNorm;
    const tp = edge.targetPortNorm;
    if (sp <= -0.49 || sp >= 0.49 || tp <= -0.49 || tp >= 0.49) {
      allPortsBounded = false;
    }
    tmpSrc[validEdgeCount] = srcIdx;
    tmpTgt[validEdgeCount] = tgtIdx;
    tmpSrcPort[validEdgeCount] = sp;
    tmpTgtPort[validEdgeCount] = tp;
    downStart[srcIdx + 1] = (downStart[srcIdx + 1] as number) + 1;
    upStart[tgtIdx + 1] = (upStart[tgtIdx + 1] as number) + 1;
    validEdgeCount += 1;
  }

  for (let i = 0; i < nodeCount; i += 1) {
    const ds = downStart[i] as number;
    const us = upStart[i] as number;
    downCursor[i] = ds;
    upCursor[i] = us;
    downStart[i + 1] = (downStart[i + 1] as number) + ds;
    upStart[i + 1] = (upStart[i + 1] as number) + us;
  }

  for (let e = 0; e < validEdgeCount; e += 1) {
    const srcIdx = tmpSrc[e] as number;
    const tgtIdx = tmpTgt[e] as number;
    const sp = tmpSrcPort[e] as number;
    const tp = tmpTgtPort[e] as number;

    const dPos = downCursor[srcIdx] as number;
    downCursor[srcIdx] = dPos + 1;
    downNbr[dPos] = tgtIdx;
    downNbrPort[dPos] = tp;
    downSelfPort[dPos] = sp;

    const uPos = upCursor[tgtIdx] as number;
    upCursor[tgtIdx] = uPos + 1;
    upNbr[uPos] = srcIdx;
    upNbrPort[uPos] = sp;
    upSelfPort[uPos] = tp;
  }

  const downAdj: CsrPortAdj = {
    start: downStart,
    nbr: downNbr,
    nbrPort: downNbrPort,
    selfPort: downSelfPort,
  };
  const upAdj: CsrPortAdj = {
    start: upStart,
    nbr: upNbr,
    nbrPort: upNbrPort,
    selfPort: upSelfPort,
  };

  if (sortBySelfPort && validEdgeCount > 1) {
    sortCsrSlicesBySelfPort(downAdj, nodeCount);
    sortCsrSlicesBySelfPort(upAdj, nodeCount);
  }

  return { upAdj, downAdj, validEdgeCount, allPortsBounded };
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
  const aFirst = vals[aStart] as number;
  const aLast = vals[aEnd - 1] as number;
  const bFirst = vals[bStart] as number;
  const bLast = vals[bEnd - 1] as number;
  if (aLast + CROSSING_EPS < bFirst) {
    return aLen * bLen;
  }
  if (bLast + CROSSING_EPS < aFirst) {
    return -aLen * bLen;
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

export interface LayeredCrossingInstrumentation {
  bandCountCalls: number;
  zeroCrossingFastExits: number;
  fenwickUpdates: number;
  snapshotRestoresWithCache: number;
  snapshotRestoresUncached: number;
  hasBandCrossingsCacheHits: number;
  hasBandCrossingsEarlyExits: number;
  hasBandCrossingsZeroCached: number;
  siftBoundedWindowCalls: number;
  siftFullMatrixCalls: number;
  siftNodesSkippedCrossingFree: number;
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
  edgeSlots: Int32Array;
  edgeCoords: Float64Array;
  edgeNext: Int32Array;
  groupEnds: Int32Array;
  bit: Int32Array;
  slotCount: Int32Array;
  slotHead: Int32Array;
  slotMinCoord: Float64Array;
  slotMaxCoord: Float64Array;
}

function countBandCrossingsFallback(
  edgeCoords: Float64Array,
  groupEnds: Int32Array,
  groupCount: number,
  edgeCount: number,
  stats?: LayeredCrossingInstrumentation
): number {
  const sortedCoords = Float64Array.from(edgeCoords.subarray(0, edgeCount));
  if (edgeCount <= 48) {
    sortFloat64Range(sortedCoords, 0, edgeCount);
  } else {
    sortedCoords.sort();
  }
  const uniqueCoords = new Float64Array(edgeCount);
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
  const bit = new Int32Array(uniqueLen + 1);
  let total = 0;
  let groupStart = 0;
  let insertedCount = 0;
  for (let g = 0; g < groupCount; g += 1) {
    const groupEnd = groupEnds[g] as number;
    if (insertedCount > 0) {
      for (let e = groupStart; e < groupEnd; e += 1) {
        const bPos = edgeCoords[e] as number;
        const ub = upperBoundFloat64(uniqueCoords, uniqueLen, bPos + CROSSING_EPS);
        let leqCount = 0;
        for (let k = ub; k > 0; k -= k & -k) {
          leqCount += bit[k] as number;
        }
        total += insertedCount - leqCount;
      }
    }
    if (g + 1 < groupCount) {
      for (let e = groupStart; e < groupEnd; e += 1) {
        const aPos = edgeCoords[e] as number;
        const bitIdx = upperBoundFloat64(uniqueCoords, uniqueLen, aPos);
        for (let k = bitIdx; k <= uniqueLen; k += k & -k) {
          bit[k] = (bit[k] as number) + 1;
        }
      }
      if (stats) {
        stats.fenwickUpdates += groupEnd - groupStart;
      }
      insertedCount += groupEnd - groupStart;
    }
    groupStart = groupEnd;
  }
  return total;
}

function countBandCrossings(
  row: Int32Array | undefined,
  nextLayerLen: number,
  downAdj: CsrPortAdj,
  posInLayer: Int32Array,
  scratch: FenwickScratch,
  stats?: LayeredCrossingInstrumentation
): number {
  if (stats) {
    stats.bandCountCalls += 1;
  }
  if (!row || row.length === 0) {
    if (stats) {
      stats.zeroCrossingFastExits += 1;
    }
    return 0;
  }
  const { edgeSlots, edgeCoords, edgeNext, groupEnds, bit, slotCount, slotHead, slotMinCoord, slotMaxCoord } =
    scratch;
  const { start: downStart, nbr: downNbr, nbrPort: downNbrPort, selfPort: downSelfPort } = downAdj;
  let edgeCount = 0;
  let groupCount = 0;
  let prevGroupsMax = Number.NEGATIVE_INFINITY;
  let hasInversion = false;
  let minSlot = nextLayerLen;
  let maxSlot = -1;
  let allPortsBounded = true;

  for (let i = 0; i < row.length; i += 1) {
    const ri = row[i] as number;
    const dStart = downStart[ri] as number;
    const dEnd = downStart[ri + 1] as number;
    if (dStart === dEnd) {
      continue;
    }
    let groupStart = dStart;
    while (groupStart < dEnd) {
      const groupPort = downSelfPort[groupStart] as number;
      let groupMax = Number.NEGATIVE_INFINITY;
      let k = groupStart;
      while (k < dEnd) {
        if (k > groupStart && Math.abs((downSelfPort[k] as number) - groupPort) > CROSSING_EPS) {
          break;
        }
        const slot = posInLayer[downNbr[k] as number] as number;
        const norm = downNbrPort[k] as number;
        const coord = slot + norm;
        if (norm <= -0.49 || norm >= 0.49 || slot < 0 || slot >= nextLayerLen) {
          allPortsBounded = false;
        }
        if (prevGroupsMax > coord + CROSSING_EPS) {
          hasInversion = true;
        }
        if (coord > groupMax) {
          groupMax = coord;
        }
        if (slot < minSlot) {
          minSlot = slot;
        }
        if (slot > maxSlot) {
          maxSlot = slot;
        }
        edgeSlots[edgeCount] = slot;
        edgeCoords[edgeCount] = coord;
        edgeCount += 1;
        k += 1;
      }
      if (groupMax > prevGroupsMax) {
        prevGroupsMax = groupMax;
      }
      groupEnds[groupCount] = edgeCount;
      groupCount += 1;
      groupStart = k;
    }
  }

  if (!hasInversion || groupCount <= 1 || edgeCount <= 1) {
    if (stats) {
      stats.zeroCrossingFastExits += 1;
    }
    return 0;
  }

  if (!allPortsBounded) {
    return countBandCrossingsFallback(edgeCoords, groupEnds, groupCount, edgeCount, stats);
  }

  if (!stats && edgeCount <= 18) {
    let total = 0;
    let gStart = 0;
    for (let g = 0; g < groupCount - 1; g += 1) {
      const gEnd = groupEnds[g] as number;
      for (let a = gStart; a < gEnd; a += 1) {
        const aCoord = edgeCoords[a] as number;
        for (let b = gEnd; b < edgeCount; b += 1) {
          if (aCoord > (edgeCoords[b] as number) + CROSSING_EPS) {
            total += 1;
          }
        }
      }
      gStart = gEnd;
    }
    return total;
  }

  const bitLen = maxSlot - minSlot + 1;
  bit.fill(0, 0, bitLen + 1);
  slotCount.fill(0, 0, bitLen);
  slotHead.fill(-1, 0, bitLen);

  let total = 0;
  let groupStart = 0;
  let insertedCount = 0;

  for (let g = 0; g < groupCount; g += 1) {
    const groupEnd = groupEnds[g] as number;
    if (insertedCount > 0) {
      for (let e = groupStart; e < groupEnd; e += 1) {
        const s = (edgeSlots[e] as number) - minSlot;
        const bCoord = edgeCoords[e] as number;
        let leqSlotCount = 0;
        for (let k = s + 1; k > 0; k -= k & -k) {
          leqSlotCount += bit[k] as number;
        }
        total += insertedCount - leqSlotCount;

        const sc = slotCount[s] as number;
        if (sc > 0) {
          const threshold = bCoord + CROSSING_EPS;
          if ((slotMinCoord[s] as number) > threshold) {
            total += sc;
          } else if ((slotMaxCoord[s] as number) > threshold) {
            for (let prev = slotHead[s] as number; prev !== -1; prev = edgeNext[prev] as number) {
              if ((edgeCoords[prev] as number) > threshold) {
                total += 1;
              }
            }
          }
        }
      }
    }
    if (g + 1 < groupCount) {
      for (let e = groupStart; e < groupEnd; e += 1) {
        const s = (edgeSlots[e] as number) - minSlot;
        const aCoord = edgeCoords[e] as number;
        for (let k = s + 1; k <= bitLen; k += k & -k) {
          bit[k] = (bit[k] as number) + 1;
        }
        const sc = slotCount[s] as number;
        if (sc === 0) {
          slotMinCoord[s] = aCoord;
          slotMaxCoord[s] = aCoord;
        } else {
          if (aCoord < (slotMinCoord[s] as number)) {
            slotMinCoord[s] = aCoord;
          }
          if (aCoord > (slotMaxCoord[s] as number)) {
            slotMaxCoord[s] = aCoord;
          }
        }
        slotCount[s] = sc + 1;
        edgeNext[e] = slotHead[s] as number;
        slotHead[s] = e;
      }
      if (stats) {
        stats.fenwickUpdates += groupEnd - groupStart;
      }
      insertedCount += groupEnd - groupStart;
    }
    groupStart = groupEnd;
  }
  return total;
}

function computeNodeSpanAtPosNorm(
  candPos: number,
  curDenom: number,
  upVals: Float64Array,
  upStart: number,
  upEnd: number,
  upLen: number,
  downVals: Float64Array,
  downStart: number,
  downEnd: number,
  downLen: number
): number {
  const normSelf = candPos / curDenom;
  let penalty = 0;
  if (upEnd > upStart) {
    if (upLen <= 1) {
      penalty += (upEnd - upStart) * Math.abs(normSelf - 0.5);
    } else {
      const invUpDenom = 1 / (upLen - 1);
      for (let i = upStart; i < upEnd; i += 1) {
        penalty += Math.abs(normSelf - (upVals[i] as number) * invUpDenom);
      }
    }
  }
  if (downEnd > downStart) {
    if (downLen <= 1) {
      penalty += (downEnd - downStart) * Math.abs(normSelf - 0.5);
    } else {
      const invDownDenom = 1 / (downLen - 1);
      for (let i = downStart; i < downEnd; i += 1) {
        penalty += Math.abs(normSelf - (downVals[i] as number) * invDownDenom);
      }
    }
  }
  return penalty;
}

const SIFT_FULL_MATRIX_EAGER_THRESHOLD = 24;
const SIFT_BOUNDED_WINDOW_THRESHOLD = SIFT_FULL_MATRIX_EAGER_THRESHOLD;

interface LayerSweepContext {
  readonly numLayers: number;
  readonly bandCount: number;
  readonly allPortsBounded: boolean;
  readonly rowIndicesByLayer: (Int32Array | undefined)[];
  readonly posInLayer: Int32Array;
  readonly upAdj: CsrPortAdj;
  readonly downAdj: CsrPortAdj;
  readonly upVals: Float64Array;
  readonly downVals: Float64Array;
  readonly upOffsets: Int32Array;
  readonly downOffsets: Int32Array;
  readonly localIdxOfNode: Int32Array;
  readonly dirtyBuf: Uint8Array;
  readonly siftSnapshotBuf: Int32Array;
  readonly crossAtPosBuf: Int32Array;
  deltaMatrixBuf: Int32Array;
  readonly nodeMinBuf: Float64Array;
  readonly nodeMaxBuf: Float64Array;
  readonly hasIncidentCrossingBuf: Uint8Array;
  readonly bandCrossings: Int32Array;
  readonly bandDirty: Uint8Array;
  readonly stats?: LayeredCrossingInstrumentation | undefined;
}

function markLayerDirtyInContext(ctx: LayerSweepContext, l: number): void {
  if (l > 0) {
    ctx.bandDirty[l - 1] = 1;
  }
  if (l < ctx.bandCount) {
    ctx.bandDirty[l] = 1;
  }
}

function hasBandCrossingsInContext(ctx: LayerSweepContext, b: number): boolean {
  const { bandDirty, bandCrossings, rowIndicesByLayer, downAdj, posInLayer, stats } = ctx;
  if (bandDirty[b] === 0) {
    if (stats) {
      stats.hasBandCrossingsCacheHits += 1;
    }
    return (bandCrossings[b] as number) > 0;
  }
  const row = rowIndicesByLayer[b];
  if (!row || row.length === 0) {
    bandCrossings[b] = 0;
    bandDirty[b] = 0;
    if (stats) {
      stats.hasBandCrossingsZeroCached += 1;
    }
    return false;
  }
  const { start: downStart, nbr: downNbr, nbrPort: downNbrPort, selfPort: downSelfPort } = downAdj;
  let prevGroupsMax = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < row.length; i += 1) {
    const ri = row[i] as number;
    const dStart = downStart[ri] as number;
    const dEnd = downStart[ri + 1] as number;
    if (dStart === dEnd) {
      continue;
    }
    let groupStart = dStart;
    while (groupStart < dEnd) {
      const groupPort = downSelfPort[groupStart] as number;
      let groupMax = Number.NEGATIVE_INFINITY;
      let k = groupStart;
      while (k < dEnd) {
        if (k > groupStart && Math.abs((downSelfPort[k] as number) - groupPort) > CROSSING_EPS) {
          break;
        }
        const coord = (posInLayer[downNbr[k] as number] as number) + (downNbrPort[k] as number);
        if (prevGroupsMax > coord + CROSSING_EPS) {
          if (stats) {
            stats.hasBandCrossingsEarlyExits += 1;
          }
          return true;
        }
        if (coord > groupMax) {
          groupMax = coord;
        }
        k += 1;
      }
      if (groupMax > prevGroupsMax) {
        prevGroupsMax = groupMax;
      }
      groupStart = k;
    }
  }
  bandCrossings[b] = 0;
  bandDirty[b] = 0;
  if (stats) {
    stats.hasBandCrossingsZeroCached += 1;
  }
  return false;
}

function prepareLayerNeighborsInContext(ctx: LayerSweepContext, row: Int32Array, curLen: number): void {
  const { localIdxOfNode, upOffsets, downOffsets, upAdj, downAdj, upVals, downVals, posInLayer } = ctx;
  const { start: upStart, nbr: upNbr, nbrPort: upNbrPort } = upAdj;
  const { start: downStart, nbr: downNbr, nbrPort: downNbrPort } = downAdj;
  let upCursor = 0;
  let downCursor = 0;
  for (let i = 0; i < curLen; i += 1) {
    const idx = row[i] as number;
    localIdxOfNode[idx] = i;

    upOffsets[i] = upCursor;
    const uStart = upStart[idx] as number;
    const uEnd = upStart[idx + 1] as number;
    if (uEnd > uStart) {
      const start = upCursor;
      for (let e = uStart; e < uEnd; e += 1) {
        upVals[upCursor] = (posInLayer[upNbr[e] as number] as number) + (upNbrPort[e] as number);
        upCursor += 1;
      }
      if (upCursor - start > 1) {
        sortFloat64Range(upVals, start, upCursor);
      }
    }

    downOffsets[i] = downCursor;
    const dStart = downStart[idx] as number;
    const dEnd = downStart[idx + 1] as number;
    if (dEnd > dStart) {
      const start = downCursor;
      for (let e = dStart; e < dEnd; e += 1) {
        downVals[downCursor] = (posInLayer[downNbr[e] as number] as number) + (downNbrPort[e] as number);
        downCursor += 1;
      }
      if (downCursor - start > 1) {
        sortFloat64Range(downVals, start, downCursor);
      }
    }
  }
  upOffsets[curLen] = upCursor;
  downOffsets[curLen] = downCursor;
}

function pairDeltaByLocalIdxInContext(ctx: LayerSweepContext, la: number, lb: number): number {
  const { upVals, upOffsets, downVals, downOffsets } = ctx;
  let delta = 0;
  const uaS = upOffsets[la] as number;
  const uaE = upOffsets[la + 1] as number;
  if (uaE > uaS) {
    const ubS = upOffsets[lb] as number;
    const ubE = upOffsets[lb + 1] as number;
    if (ubE > ubS) {
      if (uaE - uaS === 1 && ubE - ubS === 1) {
        const a0 = upVals[uaS] as number;
        const b0 = upVals[ubS] as number;
        if (b0 > a0 + CROSSING_EPS) delta += 1;
        else if (a0 > b0 + CROSSING_EPS) delta -= 1;
      } else {
        delta += pairCrossingDeltaSorted(upVals, uaS, uaE, ubS, ubE);
      }
    }
  }
  const daS = downOffsets[la] as number;
  const daE = downOffsets[la + 1] as number;
  if (daE > daS) {
    const dbS = downOffsets[lb] as number;
    const dbE = downOffsets[lb + 1] as number;
    if (dbE > dbS) {
      if (daE - daS === 1 && dbE - dbS === 1) {
        const a0 = downVals[daS] as number;
        const b0 = downVals[dbS] as number;
        if (b0 > a0 + CROSSING_EPS) delta += 1;
        else if (a0 > b0 + CROSSING_EPS) delta -= 1;
      } else {
        delta += pairCrossingDeltaSorted(downVals, daS, daE, dbS, dbE);
      }
    }
  }
  return delta;
}

function markNodesWithBandCrossingsInContext(
  ctx: LayerSweepContext,
  row: Int32Array,
  curLen: number,
  adj: CsrPortAdj
): void {
  const { posInLayer, nodeMinBuf, nodeMaxBuf, hasIncidentCrossingBuf } = ctx;
  const { start, nbr, nbrPort } = adj;
  for (let r = 0; r < curLen; r += 1) {
    const idx = row[r] as number;
    const s = start[idx] as number;
    const e = start[idx + 1] as number;
    if (s === e) {
      nodeMinBuf[r] = Number.POSITIVE_INFINITY;
      nodeMaxBuf[r] = Number.NEGATIVE_INFINITY;
      continue;
    }
    let mn = Number.POSITIVE_INFINITY;
    let mx = Number.NEGATIVE_INFINITY;
    for (let k = s; k < e; k += 1) {
      const c = (posInLayer[nbr[k] as number] as number) + (nbrPort[k] as number);
      if (c < mn) mn = c;
      if (c > mx) mx = c;
    }
    nodeMinBuf[r] = mn;
    nodeMaxBuf[r] = mx;
  }
  let prefixMax = Number.NEGATIVE_INFINITY;
  for (let r = 0; r < curLen; r += 1) {
    const mn = nodeMinBuf[r] as number;
    if (mn < Number.POSITIVE_INFINITY && prefixMax > mn + CROSSING_EPS) {
      hasIncidentCrossingBuf[r] = 1;
    }
    const mx = nodeMaxBuf[r] as number;
    if (mx > prefixMax) {
      prefixMax = mx;
    }
  }
  let suffixMin = Number.POSITIVE_INFINITY;
  for (let r = curLen - 1; r >= 0; r -= 1) {
    const mx = nodeMaxBuf[r] as number;
    if (mx > Number.NEGATIVE_INFINITY && suffixMin < mx - CROSSING_EPS) {
      hasIncidentCrossingBuf[r] = 1;
    }
    const mn = nodeMinBuf[r] as number;
    if (mn < suffixMin) {
      suffixMin = mn;
    }
  }
}

function greedySwitchLayerInContext(ctx: LayerSweepContext, layerIdx: number): boolean {
  const row = ctx.rowIndicesByLayer[layerIdx];
  if (!row || row.length <= 1) {
    return false;
  }
  const curLen = row.length;
  prepareLayerNeighborsInContext(ctx, row, curLen);
  const { dirtyBuf, localIdxOfNode, posInLayer } = ctx;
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
      if (pairDeltaByLocalIdxInContext(ctx, la, lb) < 0) {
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
}

function siftLayerIncrementalInContext(ctx: LayerSweepContext, layerIdx: number): boolean {
  const {
    rowIndicesByLayer,
    bandCount,
    numLayers,
    upAdj,
    downAdj,
    upOffsets,
    downOffsets,
    upVals,
    downVals,
    localIdxOfNode,
    posInLayer,
    siftSnapshotBuf,
    crossAtPosBuf,
    hasIncidentCrossingBuf,
    stats,
  } = ctx;
  const row = rowIndicesByLayer[layerIdx];
  if (!row || row.length <= 2) {
    return false;
  }
  const hasUpCross = layerIdx > 0 && hasBandCrossingsInContext(ctx, layerIdx - 1);
  const hasDownCross = layerIdx < bandCount && hasBandCrossingsInContext(ctx, layerIdx);
  if (!hasUpCross && !hasDownCross) {
    return false;
  }
  const curLen = row.length;
  hasIncidentCrossingBuf.fill(0, 0, curLen);
  if (hasUpCross) {
    markNodesWithBandCrossingsInContext(ctx, row, curLen, upAdj);
  }
  if (hasDownCross) {
    markNodesWithBandCrossingsInContext(ctx, row, curLen, downAdj);
  }

  let markedCount = 0;
  let skippedConnected = 0;
  for (let r = 0; r < curLen; r += 1) {
    if (hasIncidentCrossingBuf[r] === 1) {
      markedCount += 1;
    } else if (stats) {
      const idx = row[r] as number;
      if (
        (upAdj.start[idx + 1] as number) > (upAdj.start[idx] as number) ||
        (downAdj.start[idx + 1] as number) > (downAdj.start[idx] as number)
      ) {
        skippedConnected += 1;
      }
    }
  }
  if (markedCount === 0) {
    if (stats && skippedConnected > 0) {
      stats.siftNodesSkippedCrossingFree += skippedConnected;
    }
    return false;
  }

  prepareLayerNeighborsInContext(ctx, row, curLen);
  const upTotal = upOffsets[curLen] as number;
  const downTotal = downOffsets[curLen] as number;
  if (upTotal === 0 && downTotal === 0) {
    return false;
  }

  const upLen = layerIdx > 0 ? (rowIndicesByLayer[layerIdx - 1]?.length ?? 0) : 0;
  const downLen = layerIdx < numLayers - 1 ? (rowIndicesByLayer[layerIdx + 1]?.length ?? 0) : 0;
  const curDenom = curLen - 1;
  let changed = false;

  for (let r = 0; r < curLen; r += 1) {
    siftSnapshotBuf[r] = row[r] as number;
  }

  // For medium and wide layers (> 24 items), run barycenter-anchored bounded-window sifting
  // (+-8 slots around origPos, plus +-8 slots around the scaled neighbor barycenter when outside
  // the local window) without allocating or populating deltaMatrixBuf, skipping nodes with zero
  // incident crossings and dynamically marking unmarked nodes that gain a crossing mid-pass.
  if (curLen > SIFT_BOUNDED_WINDOW_THRESHOLD) {
    if (stats) {
      stats.siftBoundedWindowCalls += 1;
    }
    const windowRadius = 8;
    const invUpDenom = upLen > 1 ? 1 / (upLen - 1) : 0;
    const invDownDenom = downLen > 1 ? 1 / (downLen - 1) : 0;
    for (let lx = 0; lx < curLen; lx += 1) {
      const xUpStart = upOffsets[lx] as number;
      const xUpEnd = upOffsets[lx + 1] as number;
      const xDownStart = downOffsets[lx] as number;
      const xDownEnd = downOffsets[lx + 1] as number;
      if (xUpStart === xUpEnd && xDownStart === xDownEnd) {
        continue;
      }
      if (hasIncidentCrossingBuf[lx] === 0) {
        if (stats) {
          stats.siftNodesSkippedCrossingFree += 1;
        }
        continue;
      }
      const x = siftSnapshotBuf[lx] as number;
      const origPos = posInLayer[x] as number;
      const localStart = Math.max(0, origPos - windowRadius);
      const localEnd = Math.min(curDenom, origPos + windowRadius);

      let normSum = 0;
      const upDeg = xUpEnd - xUpStart;
      if (upDeg > 0) {
        if (upLen <= 1) {
          normSum += upDeg * 0.5;
        } else {
          for (let i = xUpStart; i < xUpEnd; i += 1) {
            normSum += (upVals[i] as number) * invUpDenom;
          }
        }
      }
      const downDeg = xDownEnd - xDownStart;
      if (downDeg > 0) {
        if (downLen <= 1) {
          normSum += downDeg * 0.5;
        } else {
          for (let i = xDownStart; i < xDownEnd; i += 1) {
            normSum += (downVals[i] as number) * invDownDenom;
          }
        }
      }
      const normBary = normSum / (upDeg + downDeg);
      const targetSlot = Math.max(0, Math.min(curDenom, Math.round(normBary * curDenom)));

      let leftBound = localStart;
      let rightBound = localEnd;
      if (targetSlot < localStart) {
        leftBound = Math.max(0, targetSlot - windowRadius);
      } else if (targetSlot > localEnd) {
        rightBound = Math.min(curDenom, targetSlot + windowRadius);
      }

      crossAtPosBuf[origPos] = 0;
      let bestDelta = 0;
      let bestDeltaCount = 1;
      let firstBestPos = origPos;
      let acc = 0;
      // Sweep left from origPos to leftBound.
      for (let r = origPos - 1; r >= leftBound; r -= 1) {
        const ly = localIdxOfNode[row[r] as number] as number;
        acc -= pairDeltaByLocalIdxInContext(ctx, lx, ly);
        crossAtPosBuf[r] = acc;
        if (acc < bestDelta) {
          bestDelta = acc;
          bestDeltaCount = 1;
          firstBestPos = r;
        } else if (acc === bestDelta) {
          bestDeltaCount += 1;
          if (r < firstBestPos) {
            firstBestPos = r;
          }
        }
      }
      // Sweep right from origPos to rightBound.
      acc = 0;
      for (let r = origPos + 1; r <= rightBound; r += 1) {
        const ly = localIdxOfNode[row[r] as number] as number;
        acc += pairDeltaByLocalIdxInContext(ctx, lx, ly);
        crossAtPosBuf[r] = acc;
        if (acc < bestDelta) {
          bestDelta = acc;
          bestDeltaCount = 1;
          firstBestPos = r;
        } else if (acc === bestDelta) {
          bestDeltaCount += 1;
        }
      }

      let bestPos = firstBestPos;
      if (bestDeltaCount > 1) {
        bestPos = bestDelta === 0 ? origPos : firstBestPos;
        let bestSpan = computeNodeSpanAtPosNorm(
          bestPos,
          curDenom,
          upVals,
          xUpStart,
          xUpEnd,
          upLen,
          downVals,
          xDownStart,
          xDownEnd,
          downLen
        );
        for (let candPos = leftBound; candPos <= rightBound; candPos += 1) {
          if (candPos === bestPos || (crossAtPosBuf[candPos] as number) !== bestDelta) {
            continue;
          }
          const candSpan = computeNodeSpanAtPosNorm(
            candPos,
            curDenom,
            upVals,
            xUpStart,
            xUpEnd,
            upLen,
            downVals,
            xDownStart,
            xDownEnd,
            downLen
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
            const ly = localIdxOfNode[moved] as number;
            if (hasIncidentCrossingBuf[ly] === 0 && pairDeltaByLocalIdxInContext(ctx, lx, ly) < 0) {
              hasIncidentCrossingBuf[ly] = 1;
            }
            row[r] = moved;
            posInLayer[moved] = r;
          }
        } else {
          for (let r = origPos; r < bestPos; r += 1) {
            const moved = row[r + 1] as number;
            const ly = localIdxOfNode[moved] as number;
            if (hasIncidentCrossingBuf[ly] === 0 && pairDeltaByLocalIdxInContext(ctx, lx, ly) > 0) {
              hasIncidentCrossingBuf[ly] = 1;
            }
            row[r] = moved;
            posInLayer[moved] = r;
          }
        }
        row[bestPos] = x;
        posInLayer[x] = bestPos;
        changed = true;
      }
    }
    if (changed) {
      markLayerDirtyInContext(ctx, layerIdx);
    }
    return changed;
  }

  if (stats) {
    stats.siftFullMatrixCalls += 1;
  }
  const matrixSize = curLen * curLen;
  if (ctx.deltaMatrixBuf.length < matrixSize) {
    ctx.deltaMatrixBuf = new Int32Array(matrixSize);
  } else {
    ctx.deltaMatrixBuf.fill(0, 0, matrixSize);
  }
  const deltaMatrixBuf = ctx.deltaMatrixBuf;

  // Populate the complete delta matrix for tiny layers (<= 24) so all rows are ready for
  // dynamic mid-pass marking and span tie-breaking.
  for (let i = 0; i < curLen; i += 1) {
    const iUpStart = upOffsets[i] as number;
    const iUpEnd = upOffsets[i + 1] as number;
    const iDownStart = downOffsets[i] as number;
    const iDownEnd = downOffsets[i + 1] as number;
    const iUpLen = iUpEnd - iUpStart;
    const iDownLen = iDownEnd - iDownStart;
    if (iUpLen === 0 && iDownLen === 0) {
      continue;
    }
    const iUp0 = iUpLen === 1 ? (upVals[iUpStart] as number) : 0;
    const iDown0 = iDownLen === 1 ? (downVals[iDownStart] as number) : 0;
    const iRowBase = i * curLen;
    for (let j = i + 1; j < curLen; j += 1) {
      let d = 0;
      if (iUpLen > 0) {
        const jUpStart = upOffsets[j] as number;
        const jUpEnd = upOffsets[j + 1] as number;
        const jUpLen = jUpEnd - jUpStart;
        if (jUpLen > 0) {
          if (iUpLen === 1 && jUpLen === 1) {
            const b0 = upVals[jUpStart] as number;
            if (b0 > iUp0 + CROSSING_EPS) d += 1;
            else if (iUp0 > b0 + CROSSING_EPS) d -= 1;
          } else {
            d += pairCrossingDeltaSorted(upVals, iUpStart, iUpEnd, jUpStart, jUpEnd);
          }
        }
      }
      if (iDownLen > 0) {
        const jDownStart = downOffsets[j] as number;
        const jDownEnd = downOffsets[j + 1] as number;
        const jDownLen = jDownEnd - jDownStart;
        if (jDownLen > 0) {
          if (iDownLen === 1 && jDownLen === 1) {
            const b0 = downVals[jDownStart] as number;
            if (b0 > iDown0 + CROSSING_EPS) d += 1;
            else if (iDown0 > b0 + CROSSING_EPS) d -= 1;
          } else {
            d += pairCrossingDeltaSorted(downVals, iDownStart, iDownEnd, jDownStart, jDownEnd);
          }
        }
      }
      if (d !== 0) {
        deltaMatrixBuf[iRowBase + j] = d;
        deltaMatrixBuf[j * curLen + i] = -d;
      }
    }
  }

  for (let lx = 0; lx < curLen; lx += 1) {
    const xUpStart = upOffsets[lx] as number;
    const xUpEnd = upOffsets[lx + 1] as number;
    const xDownStart = downOffsets[lx] as number;
    const xDownEnd = downOffsets[lx + 1] as number;
    if (xUpStart === xUpEnd && xDownStart === xDownEnd) {
      continue;
    }
    if (hasIncidentCrossingBuf[lx] === 0) {
      if (stats) {
        stats.siftNodesSkippedCrossingFree += 1;
      }
      continue;
    }
    const lxRowBase = lx * curLen;

    const x = siftSnapshotBuf[lx] as number;
    const origPos = posInLayer[x] as number;

    let relCross = 0;
    crossAtPosBuf[0] = 0;
    let minCross = 0;
    let minCrossCount = 1;
    let firstMinPos = 0;
    let slot = 0;
    for (let r = 0; r < curLen; r += 1) {
      if (r === origPos) {
        continue;
      }
      const y = row[r] as number;
      const ly = localIdxOfNode[y] as number;
      relCross += deltaMatrixBuf[lxRowBase + ly] as number;
      slot += 1;
      crossAtPosBuf[slot] = relCross;
      if (relCross < minCross) {
        minCross = relCross;
        minCrossCount = 1;
        firstMinPos = slot;
      } else if (relCross === minCross) {
        minCrossCount += 1;
      }
    }

    let bestPos = firstMinPos;
    if (minCrossCount > 1) {
      bestPos = (crossAtPosBuf[origPos] as number) === minCross ? origPos : firstMinPos;
      let bestSpan = computeNodeSpanAtPosNorm(
        bestPos,
        curDenom,
        upVals,
        xUpStart,
        xUpEnd,
        upLen,
        downVals,
        xDownStart,
        xDownEnd,
        downLen
      );
      for (let candPos = 0; candPos < curLen; candPos += 1) {
        if (candPos === bestPos || (crossAtPosBuf[candPos] as number) !== minCross) {
          continue;
        }
        const candSpan = computeNodeSpanAtPosNorm(
          candPos,
          curDenom,
          upVals,
          xUpStart,
          xUpEnd,
          upLen,
          downVals,
          xDownStart,
          xDownEnd,
          downLen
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
          const ly = localIdxOfNode[moved] as number;
          if (hasIncidentCrossingBuf[ly] === 0 && (deltaMatrixBuf[lxRowBase + ly] as number) < 0) {
            hasIncidentCrossingBuf[ly] = 1;
          }
          row[r] = moved;
          posInLayer[moved] = r;
        }
      } else {
        for (let r = origPos; r < bestPos; r += 1) {
          const moved = row[r + 1] as number;
          const ly = localIdxOfNode[moved] as number;
          if (hasIncidentCrossingBuf[ly] === 0 && (deltaMatrixBuf[lxRowBase + ly] as number) > 0) {
            hasIncidentCrossingBuf[ly] = 1;
          }
          row[r] = moved;
          posInLayer[moved] = r;
        }
      }
      row[bestPos] = x;
      posInLayer[x] = bestPos;
      changed = true;
    }
  }
  if (changed) {
    markLayerDirtyInContext(ctx, layerIdx);
  }
  return changed;
}

interface OptScratchPool {
  itemCap: number;
  edgeCap: number;
  slotCap: number;
  posInLayer: Int32Array;
  bary: Float64Array;
  localIdxOfNode: Int32Array;
  exclusiveMaskBuf: Uint8Array;
  seedVisited: Uint8Array;
  seedItemLayer: Int32Array;
  edgeSlots: Int32Array;
  edgeCoords: Float64Array;
  edgeNext: Int32Array;
  groupEnds: Int32Array;
  upVals: Float64Array;
  downVals: Float64Array;
  bit: Int32Array;
  slotCount: Int32Array;
  slotHead: Int32Array;
  slotMinCoord: Float64Array;
  slotMaxCoord: Float64Array;
  nodeMinBuf: Float64Array;
  nodeMaxBuf: Float64Array;
  hasIncidentCrossingBuf: Uint8Array;
  upOffsets: Int32Array;
  downOffsets: Int32Array;
  dirtyBuf: Uint8Array;
  siftSnapshotBuf: Int32Array;
  crossAtPosBuf: Int32Array;
  sortScratch: Int32Array;
  savedRowBuf: Int32Array;
  savedNextBuf: Int32Array;
  bestRowBuf: Int32Array;
  bestNextBuf: Int32Array;
  candFlagsBuf: Uint8Array;
  deltaMatrixBuf: Int32Array;
}

const OPT_POOL_MAX_ITEMS = 4096;
const OPT_POOL_MAX_EDGES = 8192;
let pooledOptScratch: OptScratchPool | null = null;

function acquireOptScratch(totalItems: number, edgeBufCap: number, slotBufCap: number): OptScratchPool {
  const crossCap = Math.max(64, slotBufCap);
  if (
    pooledOptScratch &&
    pooledOptScratch.itemCap >= totalItems &&
    pooledOptScratch.edgeCap >= edgeBufCap &&
    pooledOptScratch.slotCap >= crossCap
  ) {
    return pooledOptScratch;
  }
  const itemCap = totalItems <= OPT_POOL_MAX_ITEMS ? Math.max(128, totalItems) : totalItems;
  const edgeCap = edgeBufCap <= OPT_POOL_MAX_EDGES ? Math.max(256, edgeBufCap) : edgeBufCap;
  const slotCap = crossCap <= OPT_POOL_MAX_ITEMS ? Math.max(64, crossCap) : crossCap;
  const pool: OptScratchPool = {
    itemCap,
    edgeCap,
    slotCap,
    posInLayer: new Int32Array(itemCap),
    bary: new Float64Array(itemCap),
    localIdxOfNode: new Int32Array(itemCap),
    exclusiveMaskBuf: new Uint8Array(itemCap),
    seedVisited: new Uint8Array(itemCap),
    seedItemLayer: new Int32Array(itemCap),
    edgeSlots: new Int32Array(edgeCap),
    edgeCoords: new Float64Array(edgeCap),
    edgeNext: new Int32Array(edgeCap),
    groupEnds: new Int32Array(edgeCap),
    upVals: new Float64Array(edgeCap),
    downVals: new Float64Array(edgeCap),
    bit: new Int32Array(slotCap + 1),
    slotCount: new Int32Array(slotCap),
    slotHead: new Int32Array(slotCap),
    slotMinCoord: new Float64Array(slotCap),
    slotMaxCoord: new Float64Array(slotCap),
    nodeMinBuf: new Float64Array(slotCap),
    nodeMaxBuf: new Float64Array(slotCap),
    hasIncidentCrossingBuf: new Uint8Array(slotCap),
    upOffsets: new Int32Array(slotCap + 1),
    downOffsets: new Int32Array(slotCap + 1),
    dirtyBuf: new Uint8Array(slotCap),
    siftSnapshotBuf: new Int32Array(slotCap),
    crossAtPosBuf: new Int32Array(slotCap),
    sortScratch: new Int32Array(slotCap),
    savedRowBuf: new Int32Array(slotCap),
    savedNextBuf: new Int32Array(slotCap),
    bestRowBuf: new Int32Array(slotCap),
    bestNextBuf: new Int32Array(slotCap),
    candFlagsBuf: new Uint8Array(slotCap),
    deltaMatrixBuf: new Int32Array(24 * 24),
  };
  if (itemCap <= OPT_POOL_MAX_ITEMS && edgeCap <= OPT_POOL_MAX_EDGES) {
    pooledOptScratch = pool;
  }
  return pool;
}

function optimizeLayeredCrossingsInternal(
  graph: LayeredGraph,
  stats?: LayeredCrossingInstrumentation
): LayeredGraph {
  const numLayers = graph.layers.length;
  let totalItems = 0;
  let maxLayerLen = 0;
  for (let l = 0; l < numLayers; l += 1) {
    const len = (graph.layers[l] as readonly LayerItem[]).length;
    totalItems += len;
    if (len > maxLayerLen) {
      maxLayerLen = len;
    }
  }
  if (totalItems <= 1 || graph.edges.length === 0) {
    return graph;
  }

  const allItems: LayerItem[] = new Array(totalItems);
  const idToIdx = new Map<string, number>();
  const rowIndicesByLayer: Int32Array[] = new Array(numLayers);
  const pool = acquireOptScratch(totalItems, Math.max(1, graph.edges.length), Math.max(1, maxLayerLen));
  const posInLayer = pool.posInLayer;
  const bary = pool.bary;

  let cursor = 0;
  for (let l = 0; l < numLayers; l += 1) {
    const layer = graph.layers[l] as readonly LayerItem[];
    const len = layer.length;
    const row = new Int32Array(len);
    for (let r = 0; r < len; r += 1) {
      const item = layer[r] as LayerItem;
      allItems[cursor] = item;
      idToIdx.set(item.id, cursor);
      row[r] = cursor;
      posInLayer[cursor] = r;
      cursor += 1;
    }
    rowIndicesByLayer[l] = row;
  }

  const { upAdj, downAdj, allPortsBounded } = buildCsrPortAdjacency(graph.edges, idToIdx, totalItems, true);

  const fenwickScratch: FenwickScratch = {
    edgeSlots: pool.edgeSlots,
    edgeCoords: pool.edgeCoords,
    edgeNext: pool.edgeNext,
    groupEnds: pool.groupEnds,
    bit: pool.bit,
    slotCount: pool.slotCount,
    slotHead: pool.slotHead,
    slotMinCoord: pool.slotMinCoord,
    slotMaxCoord: pool.slotMaxCoord,
  };

  const bandCount = Math.max(0, numLayers - 1);
  const bandCrossings = new Int32Array(bandCount);
  const bandDirty = new Uint8Array(bandCount);
  bandDirty.fill(1);
  const hasIncidentCrossingBuf = pool.hasIncidentCrossingBuf;

  const sweepCtx: LayerSweepContext = {
    numLayers,
    bandCount,
    allPortsBounded,
    rowIndicesByLayer,
    posInLayer,
    upAdj,
    downAdj,
    upVals: pool.upVals,
    downVals: pool.downVals,
    upOffsets: pool.upOffsets,
    downOffsets: pool.downOffsets,
    localIdxOfNode: pool.localIdxOfNode,
    dirtyBuf: pool.dirtyBuf,
    siftSnapshotBuf: pool.siftSnapshotBuf,
    crossAtPosBuf: pool.crossAtPosBuf,
    deltaMatrixBuf: pool.deltaMatrixBuf,
    nodeMinBuf: pool.nodeMinBuf,
    nodeMaxBuf: pool.nodeMaxBuf,
    hasIncidentCrossingBuf,
    bandCrossings,
    bandDirty,
    stats,
  };

  const markLayerDirty = (l: number): void => {
    markLayerDirtyInContext(sweepCtx, l);
  };

  const getBandCrossings = (b: number): number => {
    if (bandDirty[b] === 1) {
      bandDirty[b] = 0;
      const nextLayerLen = rowIndicesByLayer[b + 1]?.length ?? 0;
      bandCrossings[b] = countBandCrossings(
        rowIndicesByLayer[b],
        nextLayerLen,
        downAdj,
        posInLayer,
        fenwickScratch,
        stats
      );
    }
    return bandCrossings[b] as number;
  };

  const computeTotalCrossings = (): number => {
    let sum = 0;
    for (let l = 0; l < bandCount; l += 1) {
      sum += getBandCrossings(l);
    }
    return sum;
  };

  const sortScratch = pool.sortScratch;
  const sortRowByBarycenter = (row: Int32Array, len: number): void => {
    if (len <= 16) {
      for (let i = 1; i < len; i += 1) {
        const key = row[i] as number;
        const keyBary = bary[key] as number;
        const keyPos = posInLayer[key] as number;
        let j = i - 1;
        while (j >= 0) {
          const cur = row[j] as number;
          const diff = (bary[cur] as number) - keyBary;
          if (Math.abs(diff) > 1e-6 ? diff <= 0 : (posInLayer[cur] as number) <= keyPos) {
            break;
          }
          row[j + 1] = cur;
          j -= 1;
        }
        row[j + 1] = key;
      }
      return;
    }
    // Bottom-up stable merge sort with zero heap allocations.
    for (let width = 1; width < len; width <<= 1) {
      for (let left = 0; left < len; left += width << 1) {
        const mid = Math.min(left + width, len);
        const right = Math.min(left + (width << 1), len);
        if (mid >= right) continue;
        let i = left;
        let j = mid;
        let k = left;
        while (i < mid && j < right) {
          const a = row[i] as number;
          const b = row[j] as number;
          const diff = (bary[a] as number) - (bary[b] as number);
          const aBeforeB =
            Math.abs(diff) > 1e-6 ? diff <= 0 : (posInLayer[a] as number) <= (posInLayer[b] as number);
          if (aBeforeB) {
            sortScratch[k] = a;
            i += 1;
          } else {
            sortScratch[k] = b;
            j += 1;
          }
          k += 1;
        }
        while (i < mid) {
          sortScratch[k] = row[i] as number;
          i += 1;
          k += 1;
        }
        while (j < right) {
          sortScratch[k] = row[j] as number;
          j += 1;
          k += 1;
        }
        for (let p = left; p < right; p += 1) {
          row[p] = sortScratch[p] as number;
        }
      }
    }
  };

  const refineLayerBarycenter = (layerIdx: number, adj: CsrPortAdj, adjLayerLen: number): boolean => {
    const row = rowIndicesByLayer[layerIdx];
    if (!row || row.length <= 1) {
      return false;
    }
    const curLen = row.length;
    const { start, nbr, nbrPort, selfPort } = adj;
    let outOfOrder = false;
    let prevVal = Number.NEGATIVE_INFINITY;
    const scale = adjLayerLen > 1 ? (adjLayerLen - 1) / (curLen - 1) : 1;

    for (let r = 0; r < curLen; r += 1) {
      const idx = row[r] as number;
      const s = start[idx] as number;
      const e = start[idx + 1] as number;
      let val: number;
      if (e > s) {
        let sum = 0;
        for (let k = s; k < e; k += 1) {
          sum += (posInLayer[nbr[k] as number] as number) + (nbrPort[k] as number) - (selfPort[k] as number);
        }
        val = sum / (e - s);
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
      sortRowByBarycenter(row, curLen);
      for (let r = 0; r < curLen; r += 1) {
        const idx = row[r] as number;
        if (posInLayer[idx] !== r) {
          posInLayer[idx] = r;
          changed = true;
        }
      }
    }
    return changed;
  };

  const greedySwitchLayer = (layerIdx: number): boolean => greedySwitchLayerInContext(sweepCtx, layerIdx);
  const siftLayerIncremental = (layerIdx: number): boolean =>
    siftLayerIncrementalInContext(sweepCtx, layerIdx);

  const computeTotalNormalizedEdgeSpan = (): number => {
    const { start: downStart, nbr: downNbr, nbrPort: downNbrPort, selfPort: downSelfPort } = downAdj;
    let span = 0;
    for (let l = 0; l < bandCount; l += 1) {
      const row = rowIndicesByLayer[l];
      const nextRow = rowIndicesByLayer[l + 1];
      if (!row || !nextRow || row.length === 0 || nextRow.length === 0) continue;
      const srcDenom = Math.max(1, row.length - 1);
      const tgtDenom = Math.max(1, nextRow.length - 1);
      const srcSingle = row.length === 1;
      const tgtSingle = nextRow.length === 1;
      for (let r = 0; r < row.length; r += 1) {
        const srcIdx = row[r] as number;
        const dStart = downStart[srcIdx] as number;
        const dEnd = downStart[srcIdx + 1] as number;
        if (dStart === dEnd) continue;
        const srcPos = posInLayer[srcIdx] as number;
        for (let k = dStart; k < dEnd; k += 1) {
          const tgtPos = posInLayer[downNbr[k] as number] as number;
          const sNorm = srcSingle ? 0.5 : (srcPos + (downSelfPort[k] as number)) / srcDenom;
          const tNorm = tgtSingle ? 0.5 : (tgtPos + (downNbrPort[k] as number)) / tgtDenom;
          span += Math.abs(sNorm - tNorm);
        }
      }
    }
    return span;
  };

  const applySnapshot = (snapRows: readonly Int32Array[], cachedBandCrossings?: Int32Array): void => {
    if (cachedBandCrossings) {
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
      bandCrossings.set(cachedBandCrossings);
      bandDirty.fill(0);
      if (stats) {
        stats.snapshotRestoresWithCache += 1;
      }
      return;
    }
    for (let l = 0; l < numLayers; l += 1) {
      const row = rowIndicesByLayer[l];
      const snap = snapRows[l];
      if (!row || !snap) continue;
      let layerChanged = false;
      for (let r = 0; r < snap.length; r += 1) {
        const idx = snap[r] as number;
        if (row[r] !== idx) {
          row[r] = idx;
          posInLayer[idx] = r;
          layerChanged = true;
        }
      }
      if (layerChanged) {
        markLayerDirty(l);
      }
    }
    if (stats) {
      stats.snapshotRestoresUncached += 1;
    }
  };

  interface RowSnapshotBuffer {
    readonly rows: Int32Array[];
    readonly bandCrossings: Int32Array;
  }

  const createRowSnapshotBuffer = (): RowSnapshotBuffer => ({
    rows: rowIndicesByLayer.map((row) => new Int32Array(row.length)),
    bandCrossings: new Int32Array(bandCount),
  });

  const copyCurrentToSnapshot = (target: RowSnapshotBuffer): void => {
    for (let l = 0; l < numLayers; l += 1) {
      const row = rowIndicesByLayer[l];
      const snap = target.rows[l];
      if (!row || !snap) continue;
      for (let r = 0; r < row.length; r += 1) {
        snap[r] = row[r] as number;
      }
    }
    target.bandCrossings.set(bandCrossings);
  };

  // Reusable scratch buffers for bounded joint parent + exclusive-leaf sifting.
  const savedRowBuf = pool.savedRowBuf;
  const savedNextBuf = pool.savedNextBuf;
  const bestRowBuf = pool.bestRowBuf;
  const bestNextBuf = pool.bestNextBuf;
  const candFlagsBuf = pool.candFlagsBuf;
  const exclusiveMaskBuf = pool.exclusiveMaskBuf;
  exclusiveMaskBuf.fill(0, 0, totalItems);

  const markNodesWithBandCrossings = (row: Int32Array, curLen: number, adj: CsrPortAdj): void => {
    markNodesWithBandCrossingsInContext(sweepCtx, row, curLen, adj);
  };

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
    const baseMidCross = getBandCrossings(layerIdx);
    const baseUpCross = layerIdx > 0 ? getBandCrossings(layerIdx - 1) : 0;
    if (baseMidCross === 0 && baseUpCross === 0) {
      return false;
    }

    const curLen = row.length;
    const nextLen = nextRow.length;
    hasIncidentCrossingBuf.fill(0, 0, curLen);
    if (baseMidCross > 0) {
      markNodesWithBandCrossings(row, curLen, downAdj);
    }
    if (baseUpCross > 0) {
      markNodesWithBandCrossings(row, curLen, upAdj);
    }

    let improvedAny = false;
    const candidateNodes: number[] = [];
    for (let r = 0; r < curLen; r += 1) {
      if (hasIncidentCrossingBuf[r] === 1) {
        candidateNodes.push(row[r] as number);
      }
    }
    if (candidateNodes.length === 0) {
      return false;
    }

    const curDenom = Math.max(1, curLen - 1);
    const nextDenom = Math.max(1, nextLen - 1);
    const prevRow = layerIdx > 0 ? rowIndicesByLayer[layerIdx - 1] : undefined;
    const prevLen = prevRow?.length ?? 0;
    const { start: downStart, nbr: downNbr, nbrPort: downNbrPort, selfPort: downSelfPort } = downAdj;
    const { start: upStart, nbr: upNbr, nbrPort: upNbrPort } = upAdj;

    const countNodeIncidentCrossings = (nodeIdx: number, nodePos: number): number => {
      let crossings = 0;
      const dStart = downStart[nodeIdx] as number;
      const dEnd = downStart[nodeIdx + 1] as number;
      if (dEnd > dStart) {
        if (dEnd - dStart > 1) {
          for (let a = dStart; a < dEnd - 1; a += 1) {
            const selfA = downSelfPort[a] as number;
            const posA = (posInLayer[downNbr[a] as number] as number) + (downNbrPort[a] as number);
            for (let b = a + 1; b < dEnd; b += 1) {
              if ((downSelfPort[b] as number) <= selfA + CROSSING_EPS) {
                continue;
              }
              const posB = (posInLayer[downNbr[b] as number] as number) + (downNbrPort[b] as number);
              if (posA > posB + CROSSING_EPS) {
                crossings += 1;
              }
            }
          }
        }
        for (let r = 0; r < curLen; r += 1) {
          if (r === nodePos) continue;
          const other = row[r] as number;
          const oStart = downStart[other] as number;
          const oEnd = downStart[other + 1] as number;
          if (oStart === oEnd) continue;
          const isLeft = r < nodePos;
          for (let a = dStart; a < dEnd; a += 1) {
            const posA = (posInLayer[downNbr[a] as number] as number) + (downNbrPort[a] as number);
            for (let b = oStart; b < oEnd; b += 1) {
              const posB = (posInLayer[downNbr[b] as number] as number) + (downNbrPort[b] as number);
              if (isLeft ? posB > posA + CROSSING_EPS : posA > posB + CROSSING_EPS) {
                crossings += 1;
              }
            }
          }
        }
      }
      const uStart = upStart[nodeIdx] as number;
      const uEnd = upStart[nodeIdx + 1] as number;
      if (uEnd > uStart) {
        for (let r = 0; r < curLen; r += 1) {
          if (r === nodePos) continue;
          const other = row[r] as number;
          const oStart = upStart[other] as number;
          const oEnd = upStart[other + 1] as number;
          if (oStart === oEnd) continue;
          const isLeft = r < nodePos;
          for (let a = uStart; a < uEnd; a += 1) {
            const posA = (posInLayer[upNbr[a] as number] as number) + (upNbrPort[a] as number);
            for (let b = oStart; b < oEnd; b += 1) {
              const posB = (posInLayer[upNbr[b] as number] as number) + (upNbrPort[b] as number);
              if (isLeft ? posB > posA + CROSSING_EPS : posA > posB + CROSSING_EPS) {
                crossings += 1;
              }
            }
          }
        }
      }
      return crossings;
    };

    const exclusiveChildren: number[] = [];
    for (let ci = 0; ci < candidateNodes.length; ci += 1) {
      const nodeIdx = candidateNodes[ci] as number;
      const dStart = downStart[nodeIdx] as number;
      const dEnd = downStart[nodeIdx + 1] as number;
      if (dStart === dEnd) {
        continue;
      }
      exclusiveChildren.length = 0;
      for (let k = dStart; k < dEnd; k += 1) {
        const childIdx = downNbr[k] as number;
        if (exclusiveMaskBuf[childIdx] === 1) {
          continue;
        }
        if ((downStart[childIdx + 1] as number) > (downStart[childIdx] as number)) {
          continue;
        }
        const cUpStart = upStart[childIdx] as number;
        const cUpEnd = upStart[childIdx + 1] as number;
        if (cUpEnd > cUpStart) {
          let allSameParent = true;
          for (let u = cUpStart; u < cUpEnd; u += 1) {
            if (upNbr[u] !== nodeIdx) {
              allSameParent = false;
              break;
            }
          }
          if (allSameParent) {
            exclusiveMaskBuf[childIdx] = 1;
            exclusiveChildren.push(childIdx);
          }
        }
      }
      if (exclusiveChildren.length === 0) {
        continue;
      }
      exclusiveChildren.sort((a, b) => (posInLayer[a] as number) - (posInLayer[b] as number));

      for (let r = 0; r < curLen; r += 1) {
        savedRowBuf[r] = row[r] as number;
      }
      for (let r = 0; r < nextLen; r += 1) {
        savedNextBuf[r] = nextRow[r] as number;
      }
      const origPos = posInLayer[nodeIdx] as number;
      const uStart = upStart[nodeIdx] as number;
      const uEnd = upStart[nodeIdx + 1] as number;

      let bestCross = countNodeIncidentCrossings(nodeIdx, origPos);
      if (bestCross === 0) {
        for (const c of exclusiveChildren) {
          exclusiveMaskBuf[c] = 0;
        }
        continue;
      }
      let hasBest = false;

      candFlagsBuf.fill(0, 0, curLen);
      if (curLen <= 10) {
        candFlagsBuf.fill(1, 0, curLen);
      } else {
        let bSum = 0;
        let bCount = 0;
        if (uEnd > uStart && prevLen > 0) {
          const scaleUp = prevLen > 1 ? curDenom / (prevLen - 1) : 0;
          for (let k = uStart; k < uEnd; k += 1) {
            bSum +=
              prevLen > 1
                ? ((posInLayer[upNbr[k] as number] as number) + (upNbrPort[k] as number)) * scaleUp
                : curDenom * 0.5;
            bCount += 1;
          }
        }
        for (let k = dStart; k < dEnd; k += 1) {
          const childIdx = downNbr[k] as number;
          if (exclusiveMaskBuf[childIdx] === 0) {
            bSum += ((posInLayer[childIdx] as number) + (downNbrPort[k] as number)) * (curDenom / nextDenom);
            bCount += 1;
          }
        }
        const centerPos = bCount > 0 ? Math.max(0, Math.min(curLen - 1, Math.round(bSum / bCount))) : origPos;
        const winRadius = curLen > 16 ? 2 : 4;
        for (
          let p = Math.max(0, centerPos - winRadius);
          p <= Math.min(curLen - 1, centerPos + winRadius);
          p += 1
        ) {
          candFlagsBuf[p] = 1;
        }
        const origRadius = curLen > 16 ? 1 : 2;
        for (
          let p = Math.max(0, origPos - origRadius);
          p <= Math.min(curLen - 1, origPos + origRadius);
          p += 1
        ) {
          candFlagsBuf[p] = 1;
        }
      }
      candFlagsBuf[origPos] = 0;

      const exclCount = exclusiveChildren.length;
      const nonExclCount = nextLen - exclCount;

      for (let candPos = 0; candPos < curLen; candPos += 1) {
        if (candFlagsBuf[candPos] === 0) {
          continue;
        }
        for (let r = 0; r < curLen; r += 1) {
          const v = savedRowBuf[r] as number;
          row[r] = v;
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

        // Relocate only exclusive children directly to the proportional slot in nextRow.
        const insertAt = Math.max(0, Math.min(nonExclCount, Math.round((candPos / curDenom) * nonExclCount)));
        let writePos = 0;
        let seenNonExcl = 0;
        let inserted = false;
        for (let r = 0; r < nextLen; r += 1) {
          const v = savedNextBuf[r] as number;
          if (exclusiveMaskBuf[v] === 1) {
            continue;
          }
          if (!inserted && seenNonExcl === insertAt) {
            for (const c of exclusiveChildren) {
              nextRow[writePos] = c;
              posInLayer[c] = writePos;
              writePos += 1;
            }
            inserted = true;
          }
          nextRow[writePos] = v;
          posInLayer[v] = writePos;
          writePos += 1;
          seenNonExcl += 1;
        }
        if (!inserted) {
          for (const c of exclusiveChildren) {
            nextRow[writePos] = c;
            posInLayer[c] = writePos;
            writePos += 1;
          }
        }

        const candCross = countNodeIncidentCrossings(nodeIdx, candPos);

        if (candCross < bestCross) {
          bestCross = candCross;
          hasBest = true;
          for (let r = 0; r < curLen; r += 1) {
            bestRowBuf[r] = row[r] as number;
          }
          for (let r = 0; r < nextLen; r += 1) {
            bestNextBuf[r] = nextRow[r] as number;
          }
          if (bestCross === 0) {
            break;
          }
        }
      }

      for (const c of exclusiveChildren) {
        exclusiveMaskBuf[c] = 0;
      }

      if (hasBest) {
        for (let r = 0; r < curLen; r += 1) {
          const v = bestRowBuf[r] as number;
          row[r] = v;
          posInLayer[v] = r;
        }
        for (let r = 0; r < nextLen; r += 1) {
          const v = bestNextBuf[r] as number;
          nextRow[r] = v;
          posInLayer[v] = r;
        }
        greedySwitchLayer(layerIdx + 1);
        markLayerDirty(layerIdx);
        markLayerDirty(layerIdx + 1);
        improvedAny = true;
      } else {
        for (let r = 0; r < curLen; r += 1) {
          const v = savedRowBuf[r] as number;
          row[r] = v;
          posInLayer[v] = r;
        }
        for (let r = 0; r < nextLen; r += 1) {
          const v = savedNextBuf[r] as number;
          nextRow[r] = v;
          posInLayer[v] = r;
        }
      }
    }
    return improvedAny;
  };

  const siftDirty = new Uint8Array(numLayers);
  const runOptimizationFromCurrent = (
    targetSnapshot: RowSnapshotBuffer
  ): {
    readonly crossings: number;
    readonly span: number;
  } => {
    let currentTotalCrossings = 0;
    for (let l = 0; l < bandCount; l += 1) {
      currentTotalCrossings += getBandCrossings(l);
    }

    let bestCrossings = currentTotalCrossings;
    copyCurrentToSnapshot(targetSnapshot);

    const maybeRecordBest = (): void => {
      for (let l = 0; l < bandCount; l += 1) {
        if (bandDirty[l] === 1) {
          bandDirty[l] = 0;
          const nextLayerLen = rowIndicesByLayer[l + 1]?.length ?? 0;
          const next = countBandCrossings(
            rowIndicesByLayer[l],
            nextLayerLen,
            downAdj,
            posInLayer,
            fenwickScratch,
            stats
          );
          currentTotalCrossings += next - (bandCrossings[l] as number);
          bandCrossings[l] = next;
        }
      }
      if (currentTotalCrossings <= bestCrossings) {
        bestCrossings = currentTotalCrossings;
        copyCurrentToSnapshot(targetSnapshot);
      }
    };

    if (bestCrossings > 0) {
      const maxSweeps = totalItems > 220 ? 2 : 4;
      for (let sweep = 0; sweep < maxSweeps; sweep += 1) {
        const sweepStartBest = bestCrossings;
        let downChanged = false;
        for (let l = 1; l < numLayers; l += 1) {
          let layerChanged = false;
          if (refineLayerBarycenter(l, upAdj, rowIndicesByLayer[l - 1]?.length ?? 0)) {
            layerChanged = true;
          }
          const needsGreedy =
            !allPortsBounded ||
            layerChanged ||
            bandDirty[l - 1] === 1 ||
            (bandCrossings[l - 1] as number) > 0 ||
            (l < bandCount && (bandDirty[l] === 1 || (bandCrossings[l] as number) > 0));
          if (needsGreedy && greedySwitchLayer(l)) {
            layerChanged = true;
          }
          if (layerChanged) {
            markLayerDirty(l);
            downChanged = true;
          }
        }
        if (downChanged) {
          maybeRecordBest();
          if (bestCrossings === 0) {
            break;
          }
        }

        let upChanged = false;
        for (let l = numLayers - 2; l >= 0; l -= 1) {
          let layerChanged = false;
          if (refineLayerBarycenter(l, downAdj, rowIndicesByLayer[l + 1]?.length ?? 0)) {
            layerChanged = true;
          }
          const needsGreedy =
            !allPortsBounded ||
            layerChanged ||
            (l > 0 && (bandDirty[l - 1] === 1 || (bandCrossings[l - 1] as number) > 0)) ||
            bandDirty[l] === 1 ||
            (bandCrossings[l] as number) > 0;
          if (needsGreedy && greedySwitchLayer(l)) {
            layerChanged = true;
          }
          if (layerChanged) {
            markLayerDirty(l);
            upChanged = true;
          }
        }
        if (upChanged) {
          maybeRecordBest();
          if (bestCrossings === 0) {
            break;
          }
        }

        if ((!downChanged && !upChanged) || (sweep >= 1 && bestCrossings >= sweepStartBest)) {
          break;
        }
      }
    }

    applySnapshot(targetSnapshot.rows, targetSnapshot.bandCrossings);

    return {
      crossings: bestCrossings,
      span: computeTotalNormalizedEdgeSpan(),
    };
  };

  const seedVisited = pool.seedVisited;
  const seedItemLayer = pool.seedItemLayer;
  for (let l = 0; l < numLayers; l += 1) {
    const row = rowIndicesByLayer[l] as Int32Array;
    for (let r = 0; r < row.length; r += 1) {
      seedItemLayer[row[r] as number] = l;
    }
  }
  const seedLayerCursor = new Int32Array(numLayers);

  const buildSubtreeSeed = (direction: 'top-down' | 'bottom-up', reverseOrder: boolean): Int32Array[] => {
    seedVisited.fill(0, 0, totalItems);
    seedLayerCursor.fill(0);
    const seededRows: Int32Array[] = new Array(numLayers);
    for (let l = 0; l < numLayers; l += 1) {
      seededRows[l] = new Int32Array((rowIndicesByLayer[l] as Int32Array).length);
    }
    const primaryAdj = direction === 'top-down' ? downAdj : upAdj;
    const secondaryAdj = direction === 'top-down' ? upAdj : downAdj;
    const pStartArr = primaryAdj.start;
    const pNbrArr = primaryAdj.nbr;
    const sStartArr = secondaryAdj.start;
    const sNbrArr = secondaryAdj.nbr;
    const reversePrimary = reverseOrder && direction === 'bottom-up';
    const reverseSecondary = reverseOrder && direction === 'top-down';

    const visit = (idx: number): void => {
      if (seedVisited[idx] === 1) return;
      seedVisited[idx] = 1;
      const l = seedItemLayer[idx] as number;
      const pos = seedLayerCursor[l] as number;
      (seededRows[l] as Int32Array)[pos] = idx;
      seedLayerCursor[l] = pos + 1;

      const ps = pStartArr[idx] as number;
      const pe = pStartArr[idx + 1] as number;
      if (reversePrimary) {
        for (let k = pe - 1; k >= ps; k -= 1) {
          visit(pNbrArr[k] as number);
        }
      } else {
        for (let k = ps; k < pe; k += 1) {
          visit(pNbrArr[k] as number);
        }
      }

      const ss = sStartArr[idx] as number;
      const se = sStartArr[idx + 1] as number;
      if (reverseSecondary) {
        for (let k = se - 1; k >= ss; k -= 1) {
          visit(sNbrArr[k] as number);
        }
      } else {
        for (let k = ss; k < se; k += 1) {
          visit(sNbrArr[k] as number);
        }
      }
    };

    const visitRow = (row: Int32Array | undefined): void => {
      if (!row) return;
      if (reverseOrder) {
        for (let r = row.length - 1; r >= 0; r -= 1) {
          visit(row[r] as number);
        }
      } else {
        for (let r = 0; r < row.length; r += 1) {
          visit(row[r] as number);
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

    return seededRows;
  };

  // Evaluate chronological seed first; adapt DFS subtree restart budget to graph size.
  // Reuse two preallocated snapshot buffers across seeds instead of cloning per restart.
  let winnerBuf = createRowSnapshotBuffer();
  let winner = runOptimizationFromCurrent(winnerBuf);
  if (winner.crossings > 0) {
    let candidateBuf = createRowSnapshotBuffer();
    const seedSpecs: readonly (readonly ['top-down' | 'bottom-up', boolean])[] =
      totalItems <= 120
        ? [
            ['top-down', false],
            ['bottom-up', false],
            ['top-down', true],
            ['bottom-up', true],
          ]
        : totalItems <= 220
          ? [
              ['top-down', false],
              ['bottom-up', false],
            ]
          : [['bottom-up', false]];
    for (const [direction, reverseOrder] of seedSpecs) {
      const seed = buildSubtreeSeed(direction, reverseOrder);
      applySnapshot(seed);
      const candidate = runOptimizationFromCurrent(candidateBuf);
      if (
        candidate.crossings < winner.crossings ||
        (candidate.crossings === winner.crossings && candidate.span < winner.span - 1e-4)
      ) {
        const prevWinnerBuf = winnerBuf;
        winnerBuf = candidateBuf;
        candidateBuf = prevWinnerBuf;
        winner = candidate;
      }
      if (winner.crossings === 0) {
        break;
      }
    }
  }
  applySnapshot(winnerBuf.rows, winnerBuf.bandCrossings);

  // Run incremental sifting (and reverse sifting when totalItems <= 200) only on the winning restart.
  if (winner.crossings > 0) {
    siftDirty.fill(0);
    for (let l = 0; l < numLayers; l += 1) {
      if (siftLayerIncremental(l)) {
        siftDirty[l] = 1;
        if (l > 0) siftDirty[l - 1] = 1;
        if (l + 1 < numLayers) siftDirty[l + 1] = 1;
      }
    }
    if (totalItems <= 200) {
      for (let l = numLayers - 1; l >= 0; l -= 1) {
        if (siftDirty[l] === 0) continue;
        if (siftLayerIncremental(l) && l > 0) {
          siftDirty[l - 1] = 1;
        }
      }
    }

    const postSiftCrossings = computeTotalCrossings();
    if (postSiftCrossings > winner.crossings) {
      applySnapshot(winnerBuf.rows, winnerBuf.bandCrossings);
    } else {
      copyCurrentToSnapshot(winnerBuf);
      winner = {
        crossings: postSiftCrossings,
        span: computeTotalNormalizedEdgeSpan(),
      };
    }
  }

  // Run bounded joint parent + exclusive-leaf sifting at most once on the winning layout.
  if (winner.crossings > 0) {
    const maxJointPasses = totalItems <= 120 ? 2 : 1;
    const jointDirty = new Uint8Array(numLayers);
    for (let pass = 0; pass < maxJointPasses; pass += 1) {
      let jointChanged = false;
      jointDirty.fill(0);
      for (let l = 0; l < numLayers - 1; l += 1) {
        if (siftParentWithLeaves(l)) {
          jointChanged = true;
          if (l > 0) jointDirty[l - 1] = 1;
          jointDirty[l] = 1;
          jointDirty[l + 1] = 1;
        }
      }
      if (!jointChanged) {
        break;
      }
      if (totalItems <= 120) {
        for (let l = 0; l < numLayers; l += 1) {
          if (jointDirty[l] === 1) {
            siftLayerIncremental(l);
          }
        }
      }
      if (computeTotalCrossings() === 0) {
        break;
      }
    }
    const postJointCrossings = computeTotalCrossings();
    if (postJointCrossings > winner.crossings) {
      applySnapshot(winnerBuf.rows, winnerBuf.bandCrossings);
    }
  }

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
    portByUnionId: graph.portByUnionId,
  };
}

/**
 * Polishes only `affectedLayers` in place by indexing those layers and their immediate neighbors
 * (`l - 1` and `l + 1`), skipping unaffected edges by layer index, and running `greedySwitchLayer`
 * (plus `siftLayerIncremental` when `totalItems <= 120`) without rebuilding full-graph indexes.
 */
function polishAffectedLayers(graph: LayeredGraph, affectedLayers: ReadonlySet<number>): LayeredGraph {
  const numLayers = graph.layers.length;
  if (numLayers === 0 || graph.edges.length === 0 || affectedLayers.size === 0) {
    return graph;
  }

  let totalItems = 0;
  for (const layer of graph.layers) {
    totalItems += layer.length;
  }
  if (totalItems <= 1) {
    return graph;
  }

  const isAffectedLayer = new Uint8Array(numLayers);
  const isIndexedLayer = new Uint8Array(numLayers);
  let hasAffected = false;
  for (const l of affectedLayers) {
    if (!Number.isInteger(l) || l < 0 || l >= numLayers) {
      continue;
    }
    hasAffected = true;
    isAffectedLayer[l] = 1;
    isIndexedLayer[l] = 1;
    if (l > 0) {
      isIndexedLayer[l - 1] = 1;
    }
    if (l + 1 < numLayers) {
      isIndexedLayer[l + 1] = 1;
    }
  }
  if (!hasAffected) {
    return graph;
  }

  let indexedItemCount = 0;
  let maxIndexedLayerLen = 0;
  for (let l = 0; l < numLayers; l += 1) {
    if (isIndexedLayer[l] === 0) {
      continue;
    }
    const len = graph.layers[l]?.length ?? 0;
    indexedItemCount += len;
    if (len > maxIndexedLayerLen) {
      maxIndexedLayerLen = len;
    }
  }
  if (indexedItemCount <= 1) {
    return graph;
  }

  const localItems: LayerItem[] = new Array(indexedItemCount);
  const idToIdx = new Map<string, number>();
  const rowIndicesByLayer: (Int32Array | undefined)[] = new Array(numLayers);
  const posInLayer = new Int32Array(indexedItemCount);

  let cursor = 0;
  for (let l = 0; l < numLayers; l += 1) {
    if (isIndexedLayer[l] === 0) {
      continue;
    }
    const layer = graph.layers[l] as readonly LayerItem[];
    const row = new Int32Array(layer.length);
    for (let r = 0; r < layer.length; r += 1) {
      const item = layer[r] as LayerItem;
      localItems[cursor] = item;
      idToIdx.set(item.id, cursor);
      row[r] = cursor;
      posInLayer[cursor] = r;
      cursor += 1;
    }
    rowIndicesByLayer[l] = row;
  }

  const runSift = totalItems <= 120;
  const { upAdj, downAdj, validEdgeCount, allPortsBounded } = buildCsrPortAdjacency(
    graph.edges,
    idToIdx,
    indexedItemCount,
    runSift,
    { numLayers, isAffectedLayer }
  );

  if (validEdgeCount === 0) {
    return graph;
  }

  const edgeBufCap = Math.max(1, validEdgeCount);
  const slotBufCap = Math.max(1, maxIndexedLayerLen);
  const bandCount = Math.max(0, numLayers - 1);
  const bandDirty = runSift ? new Uint8Array(bandCount) : new Uint8Array(0);
  if (runSift) {
    bandDirty.fill(1);
  }

  const sweepCtx: LayerSweepContext = {
    numLayers,
    bandCount,
    allPortsBounded,
    rowIndicesByLayer,
    posInLayer,
    upAdj,
    downAdj,
    upVals: new Float64Array(edgeBufCap),
    downVals: new Float64Array(edgeBufCap),
    upOffsets: new Int32Array(maxIndexedLayerLen + 1),
    downOffsets: new Int32Array(maxIndexedLayerLen + 1),
    localIdxOfNode: new Int32Array(indexedItemCount),
    dirtyBuf: new Uint8Array(slotBufCap),
    siftSnapshotBuf: runSift ? new Int32Array(slotBufCap) : new Int32Array(0),
    crossAtPosBuf: runSift ? new Int32Array(Math.max(64, maxIndexedLayerLen)) : new Int32Array(0),
    deltaMatrixBuf: new Int32Array(0),
    nodeMinBuf: runSift ? new Float64Array(slotBufCap) : new Float64Array(0),
    nodeMaxBuf: runSift ? new Float64Array(slotBufCap) : new Float64Array(0),
    hasIncidentCrossingBuf: runSift ? new Uint8Array(slotBufCap) : new Uint8Array(0),
    bandCrossings: runSift ? new Int32Array(bandCount) : new Int32Array(0),
    bandDirty,
  };

  const layerChanged = new Uint8Array(numLayers);
  let anyChanged = false;
  for (let l = 0; l < numLayers; l += 1) {
    if (isAffectedLayer[l] === 0) {
      continue;
    }
    if (greedySwitchLayerInContext(sweepCtx, l)) {
      if (runSift) {
        markLayerDirtyInContext(sweepCtx, l);
      }
      layerChanged[l] = 1;
      anyChanged = true;
    }
    if (runSift && siftLayerIncrementalInContext(sweepCtx, l)) {
      layerChanged[l] = 1;
      anyChanged = true;
    }
  }

  if (!anyChanged) {
    return graph;
  }

  const orderedLayers: (readonly LayerItem[])[] = graph.layers.map((layer, l) => {
    if (layerChanged[l] === 0) {
      return layer;
    }
    const row = rowIndicesByLayer[l];
    if (!row) {
      return layer;
    }
    const out: LayerItem[] = new Array(row.length);
    for (let r = 0; r < row.length; r += 1) {
      out[r] = localItems[row[r] as number] as LayerItem;
    }
    return out;
  });

  return {
    layers: orderedLayers,
    edges: graph.edges,
    dummyChainsByEdgeKey: graph.dummyChainsByEdgeKey,
    portsByUnitId: graph.portsByUnitId,
    portByUnionId: graph.portByUnionId,
  };
}

/**
 * Port-aware bidirectional barycenter + O(k^2) incremental 2-sided sifting crossing minimization
 * over the unified unit + multi-generation dummy layered graph, retaining the global best order.
 */
export function minimizeLayeredCrossings(graph: LayeredGraph): LayeredGraph {
  return optimizeLayeredCrossingsInternal(graph);
}

/** @internal Test-only entry point returning crossing-counter instrumentation alongside the minimized graph. */
export function minimizeLayeredCrossingsWithStats(graph: LayeredGraph): {
  readonly graph: LayeredGraph;
  readonly stats: LayeredCrossingInstrumentation;
} {
  const stats: LayeredCrossingInstrumentation = {
    bandCountCalls: 0,
    zeroCrossingFastExits: 0,
    fenwickUpdates: 0,
    snapshotRestoresWithCache: 0,
    snapshotRestoresUncached: 0,
    hasBandCrossingsCacheHits: 0,
    hasBandCrossingsEarlyExits: 0,
    hasBandCrossingsZeroCached: 0,
    siftBoundedWindowCalls: 0,
    siftFullMatrixCalls: 0,
    siftNodesSkippedCrossingFree: 0,
  };
  return {
    graph: optimizeLayeredCrossingsInternal(graph, stats),
    stats,
  };
}

/**
 * Applies flipped 2-person couple orientations onto an already-converged layered graph without
 * rebuilding from scratch, updates only affected unit footprints/ports/edges, and runs a single
 * local polish pass on layers adjacent to flipped couples.
 */
export function applyOrientedCouplesAndPolish(
  orientedModel: ArchivalTreeModel,
  orderedGraph: LayeredGraph,
  flippedUnitIds: ReadonlySet<string>,
  computeFootprint: (
    model: ArchivalTreeModel,
    unit: TreeFamilyUnit,
    ports: ReadonlyMap<string, UnionPortSlot>
  ) => UnitFootprintSize
): LayeredGraph {
  if (flippedUnitIds.size === 0) {
    return orderedGraph;
  }

  const hasPerUnitPortMaps = orderedGraph.portsByUnitId.size > 0;
  const nextPortsByUnitId = hasPerUnitPortMaps
    ? new Map(orderedGraph.portsByUnitId)
    : orderedGraph.portsByUnitId;
  const nextPortByUnionId = orderedGraph.portByUnionId ? new Map(orderedGraph.portByUnionId) : undefined;
  const flippedFootprints = new Map<string, UnitFootprintSize>();
  const flippedSourcePort = new Map<string, { readonly offsetX: number; readonly norm: number }>();
  const affectedLayers = new Set<number>();
  const cardStride = ARCHIVAL_NODE_W + ARCHIVAL_SPOUSE_GAP;

  const nextLayers: LayerItem[][] = orderedGraph.layers.map((layer, layerIdx) => {
    let layerChanged = false;
    const mapped = layer.map((item) => {
      if (item.kind !== 'unit' || !flippedUnitIds.has(item.id)) {
        return item;
      }
      const updatedUnit = orientedModel.unitsById.get(item.id);
      if (!updatedUnit) {
        return item;
      }
      layerChanged = true;
      let footprintPorts: ReadonlyMap<string, UnionPortSlot>;
      let singleSlot: UnionPortSlot | undefined;
      if (updatedUnit.unionIds.length === 1) {
        const s = resolveSingleUnitUnionPort(orientedModel, updatedUnit);
        if (s) {
          singleSlot = s;
          nextPortByUnionId?.set(s.unionId, s);
          if (hasPerUnitPortMaps || !nextPortByUnionId) {
            const m = new Map<string, UnionPortSlot>();
            m.set(s.unionId, s);
            if (hasPerUnitPortMaps) {
              (nextPortsByUnitId as Map<string, ReadonlyMap<string, UnionPortSlot>>).set(updatedUnit.id, m);
            }
            footprintPorts = m;
          } else {
            footprintPorts = nextPortByUnionId;
          }
        } else {
          footprintPorts = EMPTY_PORT_MAP;
          if (hasPerUnitPortMaps) {
            (nextPortsByUnitId as Map<string, ReadonlyMap<string, UnionPortSlot>>).set(
              updatedUnit.id,
              EMPTY_PORT_MAP
            );
          }
        }
      } else {
        const portSlots = resolveUnitUnionPorts(orientedModel, updatedUnit);
        if (portSlots.length === 0) {
          footprintPorts = EMPTY_PORT_MAP;
          if (hasPerUnitPortMaps) {
            (nextPortsByUnitId as Map<string, ReadonlyMap<string, UnionPortSlot>>).set(
              updatedUnit.id,
              EMPTY_PORT_MAP
            );
          }
        } else if (hasPerUnitPortMaps || !nextPortByUnionId) {
          const mutableMap = new Map<string, UnionPortSlot>();
          for (let p = 0; p < portSlots.length; p += 1) {
            const slot = portSlots[p] as UnionPortSlot;
            mutableMap.set(slot.unionId, slot);
            nextPortByUnionId?.set(slot.unionId, slot);
          }
          if (hasPerUnitPortMaps) {
            (nextPortsByUnitId as Map<string, ReadonlyMap<string, UnionPortSlot>>).set(
              updatedUnit.id,
              mutableMap
            );
          }
          footprintPorts = mutableMap;
          if (portSlots.length === 1) {
            singleSlot = portSlots[0];
          }
        } else {
          for (let p = 0; p < portSlots.length; p += 1) {
            const slot = portSlots[p] as UnionPortSlot;
            nextPortByUnionId.set(slot.unionId, slot);
          }
          footprintPorts = nextPortByUnionId;
          if (portSlots.length === 1) {
            singleSlot = portSlots[0];
          }
        }
      }
      const footprint = computeFootprint(orientedModel, updatedUnit, footprintPorts);
      flippedFootprints.set(updatedUnit.id, footprint);
      if (singleSlot) {
        flippedSourcePort.set(updatedUnit.id, {
          offsetX: footprint.memberOffsetX + singleSlot.relativeX,
          norm: singleSlot.normalizedOffset,
        });
      }
      return {
        ...item,
        unit: updatedUnit,
        width: footprint.width,
        memberOffsetX: footprint.memberOffsetX,
      };
    });
    if (layerChanged) {
      affectedLayers.add(layerIdx);
      if (layerIdx > 0) affectedLayers.add(layerIdx - 1);
      if (layerIdx + 1 < orderedGraph.layers.length) affectedLayers.add(layerIdx + 1);
    }
    return mapped;
  });

  if (affectedLayers.size === 0) {
    return orderedGraph;
  }

  const nextEdges: LayeredEdge[] = orderedGraph.edges.map((edge) => {
    const srcFlipped = flippedUnitIds.has(edge.sourceId);
    const tgtFlipped = flippedUnitIds.has(edge.targetId);
    if (!srcFlipped && !tgtFlipped) {
      return edge;
    }
    let sourcePortOffsetX = edge.sourcePortOffsetX;
    let sourcePortNorm = edge.sourcePortNorm;
    if (srcFlipped) {
      const sp = flippedSourcePort.get(edge.sourceId);
      if (sp) {
        sourcePortOffsetX = sp.offsetX;
        sourcePortNorm = sp.norm;
      }
    }
    let targetPortOffsetX = edge.targetPortOffsetX;
    let targetPortNorm = edge.targetPortNorm;
    if (tgtFlipped && Math.abs(edge.targetPortNorm) >= CROSSING_EPS) {
      const fp = flippedFootprints.get(edge.targetId);
      const nextMemberIdx = edge.targetPortNorm < 0 ? 1 : 0;
      targetPortNorm = -edge.targetPortNorm;
      if (fp) {
        targetPortOffsetX = Math.round(fp.memberOffsetX + nextMemberIdx * cardStride + ARCHIVAL_NODE_W / 2);
      }
    }
    return {
      ...edge,
      sourcePortOffsetX,
      sourcePortNorm,
      targetPortOffsetX,
      targetPortNorm,
    };
  });

  const updatedGraph: LayeredGraph = {
    layers: nextLayers,
    edges: nextEdges,
    dummyChainsByEdgeKey: orderedGraph.dummyChainsByEdgeKey,
    portsByUnitId: nextPortsByUnitId,
    portByUnionId: nextPortByUnionId,
  };
  return polishAffectedLayers(updatedGraph, affectedLayers);
}

interface OrientScratch {
  cap: number;
  posArr: Int32Array;
  lenArr: Int32Array;
  leftSum: Float64Array;
  leftCount: Int32Array;
  rightSum: Float64Array;
  rightCount: Int32Array;
}

let pooledOrientScratch: OrientScratch | null = null;

function acquireOrientScratch(total: number): OrientScratch {
  if (pooledOrientScratch && pooledOrientScratch.cap >= total) {
    return pooledOrientScratch;
  }
  const cap = total <= OPT_POOL_MAX_ITEMS ? Math.max(128, total) : total;
  const s: OrientScratch = {
    cap,
    posArr: new Int32Array(cap),
    lenArr: new Int32Array(cap),
    leftSum: new Float64Array(cap),
    leftCount: new Int32Array(cap),
    rightSum: new Float64Array(cap),
    rightCount: new Int32Array(cap),
  };
  if (cap <= OPT_POOL_MAX_ITEMS) {
    pooledOrientScratch = s;
  }
  return s;
}

/**
 * Orients 2-person couples `[A, B]` toward their respective upper parent positions in an ordered
 * layered graph so incoming parent edges do not cross above a couple card pair.
 * Returns a new model view (without mutating the input), the flipped count, and flipped unit IDs.
 */
export function orientCouplesTowardParents(
  model: ArchivalTreeModel,
  orderedGraph: LayeredGraph
): {
  readonly model: ArchivalTreeModel;
  readonly flippedCount: number;
  readonly flippedUnitIds: ReadonlySet<string>;
} {
  let totalItems = 0;
  for (let l = 0; l < orderedGraph.layers.length; l += 1) {
    totalItems += (orderedGraph.layers[l] as readonly LayerItem[]).length;
  }
  const idToIdx = new Map<string, number>();
  const oScratch = acquireOrientScratch(totalItems);
  const { posArr, lenArr, leftSum, leftCount, rightSum, rightCount } = oScratch;
  leftSum.fill(0, 0, totalItems);
  leftCount.fill(0, 0, totalItems);
  rightSum.fill(0, 0, totalItems);
  rightCount.fill(0, 0, totalItems);
  let cursor = 0;
  for (let l = 0; l < orderedGraph.layers.length; l += 1) {
    const layer = orderedGraph.layers[l] as readonly LayerItem[];
    const layerLen = layer.length;
    for (let r = 0; r < layerLen; r += 1) {
      idToIdx.set((layer[r] as LayerItem).id, cursor);
      posArr[cursor] = r;
      lenArr[cursor] = layerLen;
      cursor += 1;
    }
  }

  const edges = orderedGraph.edges;
  for (let e = 0; e < edges.length; e += 1) {
    const edge = edges[e] as LayeredEdge;
    if (Math.abs(edge.targetPortNorm) < CROSSING_EPS) {
      continue;
    }
    const srcIdx = idToIdx.get(edge.sourceId);
    const tgtIdx = idToIdx.get(edge.targetId);
    if (srcIdx === undefined || tgtIdx === undefined) {
      continue;
    }
    const srcLen = lenArr[srcIdx] as number;
    const srcCoord = (posArr[srcIdx] as number) + edge.sourcePortNorm;
    const srcNorm = srcLen <= 1 ? 0.5 : srcCoord / (srcLen - 1);
    if (edge.targetPortNorm < 0) {
      leftSum[tgtIdx] = (leftSum[tgtIdx] as number) + srcNorm;
      leftCount[tgtIdx] = (leftCount[tgtIdx] as number) + 1;
    } else {
      rightSum[tgtIdx] = (rightSum[tgtIdx] as number) + srcNorm;
      rightCount[tgtIdx] = (rightCount[tgtIdx] as number) + 1;
    }
  }

  let flippedCount = 0;
  const flippedUnitsById = new Map<string, TreeFamilyUnit>();
  let idxCursor = 0;

  for (let l = 0; l < orderedGraph.layers.length; l += 1) {
    const layer = orderedGraph.layers[l] as readonly LayerItem[];
    const layerLen = layer.length;
    for (let r = 0; r < layerLen; r += 1) {
      const idx = idxCursor;
      idxCursor += 1;
      const item = layer[r] as LayerItem;
      if (item.kind !== 'unit') continue;
      const unit = item.unit;
      if (unit.orderedMemberIds.length !== 2 || unit.unionIds.length > 1) {
        continue;
      }
      const lc = leftCount[idx] as number;
      const rc = rightCount[idx] as number;
      if (lc === 0 && rc === 0) continue;
      let shouldFlip = false;
      if (lc > 0 && rc > 0) {
        shouldFlip = (leftSum[idx] as number) / lc > (rightSum[idx] as number) / rc + CROSSING_EPS;
      } else if (layerLen > 1) {
        const unitNorm = r / (layerLen - 1);
        shouldFlip =
          lc > 0
            ? (leftSum[idx] as number) / lc > unitNorm + 0.08
            : (rightSum[idx] as number) / rc < unitNorm - 0.08;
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
    return { model, flippedCount: 0, flippedUnitIds: new Set<string>() };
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
    flippedUnitIds: new Set(flippedUnitsById.keys()),
  };
}
