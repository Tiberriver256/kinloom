import { assignBrandesKopfXIndexed } from './brandesKopf.js';
import {
  assignBusTracksWithConstraintGraph,
  BUS_LANE_SPACING,
  type BusConstraintInput,
} from './busConstraintRouting.js';
import {
  applyOrientedCouplesAndPolish,
  buildLayeredGraphForLayout,
  DUMMY_CHANNEL_WIDTH,
  type DummyChainEntry,
  makeLayeredEdgeKey,
  minimizeLayeredCrossings,
  orientCouplesTowardParents,
  type UnitFootprintSize,
} from './layeredChannels.js';
import type { UnionPortSlot } from './layeredPorts.js';
import {
  ARCHIVAL_EARLY_CHIP_H,
  ARCHIVAL_EARLY_CHIP_W,
  ARCHIVAL_EARLY_STRIP_GAP,
  ARCHIVAL_GEN_MIN_GAP,
  ARCHIVAL_HANGING_COL_GAP,
  ARCHIVAL_HANGING_ROW_GAP,
  ARCHIVAL_NODE_H,
  ARCHIVAL_NODE_W,
  ARCHIVAL_SPOUSE_GAP,
  type ArchivalDiagramLayout,
  type ArchivalTreeModel,
  type DiagramBounds,
  type DiagramEarlyLossChip,
  type DiagramEarlyLossStrip,
  type DiagramGenBand,
  type DiagramHangingGridRail,
  type DiagramOrthogonalBus,
  type DiagramOrthogonalDrop,
  type DiagramPlacedNode,
  type DiagramPoint,
  type DiagramSiblingToggle,
  type DiagramUnionHub,
  formatUnionOtherChildrenLabel,
  type TreeFamilyUnit,
} from './types.js';

export interface ObstacleRect {
  readonly idx: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly ownerId: string;
  readonly kind: 'node' | 'early_strip' | 'sibling_toggle';
}

const OBSTACLE_PAD_X = 4;
const OBSTACLE_PAD_Y = 1;
const MIN_SAFE_CORRIDOR_X = 136;
const Y_STRIPE_SHIFT = 7; // 128px vertical buckets
const CHANNEL_TOP_MARGIN = 16;
const CHANNEL_BOTTOM_MARGIN = 16;
const LATERAL_STEM_GAP = 14;
const EARLY_STRIP_MIN_WIDTH = 194;
const EARLY_STRIP_PAD_X = 12;
const EARLY_CHIP_GAP = 8;
const EARLY_CHIP_MULTI_MIN_W = 128;

interface EarlyLossStripMetrics {
  readonly chipsPerRow: number;
  readonly chipRows: number;
  readonly chipWidth: number;
  readonly stripWidth: number;
  readonly stripHeight: number;
}

interface RawBusDrop {
  readonly childId: string;
  readonly railAttachX: number;
  readonly childCenterX: number;
  readonly toY: number;
  readonly isDirect: boolean;
  readonly dummyChain: readonly DummyChainEntry[] | undefined;
}

interface BusDraft {
  readonly union: ArchivalTreeModel['unions'][number];
  readonly hub: DiagramUnionHub;
  readonly rawDrops: readonly RawBusDrop[];
  readonly minChildTopY: number;
  readonly meanChildX: number;
  readonly railMinX: number;
  readonly railMaxX: number;
  readonly anyDirectDrop: boolean;
}

function computeEarlyLossStripMetrics(count: number): EarlyLossStripMetrics {
  const chipsPerRow = Math.min(3, count);
  const chipRows = Math.ceil(count / chipsPerRow);
  const minChipW =
    chipsPerRow === 1 ? ARCHIVAL_EARLY_CHIP_W : Math.max(ARCHIVAL_EARLY_CHIP_W, EARLY_CHIP_MULTI_MIN_W);
  const rawStripW =
    chipsPerRow * minChipW + Math.max(0, chipsPerRow - 1) * EARLY_CHIP_GAP + EARLY_STRIP_PAD_X * 2;
  const stripWidth = Math.max(EARLY_STRIP_MIN_WIDTH, rawStripW);
  const innerWidth = stripWidth - EARLY_STRIP_PAD_X * 2 - Math.max(0, chipsPerRow - 1) * EARLY_CHIP_GAP;
  const chipWidth = Math.floor(innerWidth / chipsPerRow);
  const stripHeight = 22 + chipRows * (ARCHIVAL_EARLY_CHIP_H + 6) + 4;
  return { chipsPerRow, chipRows, chipWidth, stripWidth, stripHeight };
}

function resolveLateralAttachmentSide(unit: TreeFamilyUnit, marriageOrder: number): 'left' | 'right' {
  if (unit.unionIds.length > 1 && marriageOrder === 1) {
    return 'left';
  }
  return 'right';
}

export interface ObstacleSpatialIndex {
  readonly all: readonly ObstacleRect[];
  readonly stripes: ObstacleRect[][];
  readonly stripePrefixMaxRight: Float64Array[];
  readonly stripeMinTop: Float64Array;
  readonly stripeMaxBottom: Float64Array;
  readonly seenStamp: Int32Array;
  stamp: number;
}

const EMPTY_FLOAT64 = new Float64Array(0);

function sortObstacleBucketByLeft(bucket: ObstacleRect[]): void {
  const len = bucket.length;
  if (len <= 16) {
    for (let i = 1; i < len; i += 1) {
      const key = bucket[i] as ObstacleRect;
      const keyLeft = key.left;
      const keyIdx = key.idx;
      let j = i - 1;
      while (j >= 0) {
        const cur = bucket[j] as ObstacleRect;
        if (cur.left < keyLeft || (cur.left === keyLeft && cur.idx <= keyIdx)) {
          break;
        }
        bucket[j + 1] = cur;
        j -= 1;
      }
      bucket[j + 1] = key;
    }
    return;
  }
  bucket.sort((a, b) => a.left - b.left || a.idx - b.idx);
}

export function buildObstacleSpatialIndex(
  all: readonly ObstacleRect[],
  maxCoordY: number
): ObstacleSpatialIndex {
  const numStripes = Math.max(1, ((maxCoordY + 256) >> Y_STRIPE_SHIFT) + 2);
  const stripes: ObstacleRect[][] = new Array(numStripes);
  for (let i = 0; i < numStripes; i += 1) {
    stripes[i] = [];
  }
  for (let i = 0; i < all.length; i += 1) {
    const obs = all[i] as ObstacleRect;
    const s0 = Math.max(0, (obs.top - OBSTACLE_PAD_Y) >> Y_STRIPE_SHIFT);
    const s1 = Math.min(numStripes - 1, Math.max(0, (obs.bottom + OBSTACLE_PAD_Y) >> Y_STRIPE_SHIFT));
    for (let s = s0; s <= s1; s += 1) {
      (stripes[s] as ObstacleRect[]).push(obs);
    }
  }
  const stripePrefixMaxRight: Float64Array[] = new Array(numStripes);
  const stripeMinTop = new Float64Array(numStripes);
  const stripeMaxBottom = new Float64Array(numStripes);
  for (let s = 0; s < numStripes; s += 1) {
    const bucket = stripes[s] as ObstacleRect[];
    const bLen = bucket.length;
    if (bLen === 0) {
      stripePrefixMaxRight[s] = EMPTY_FLOAT64;
      stripeMinTop[s] = Number.POSITIVE_INFINITY;
      stripeMaxBottom[s] = Number.NEGATIVE_INFINITY;
      continue;
    }
    if (bLen > 1) {
      sortObstacleBucketByLeft(bucket);
    }
    const maxR = new Float64Array(bLen);
    let running = Number.NEGATIVE_INFINITY;
    let minTop = Number.POSITIVE_INFINITY;
    let maxBottom = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < bLen; i += 1) {
      const obs = bucket[i] as ObstacleRect;
      const r = obs.right + OBSTACLE_PAD_X;
      if (r > running) running = r;
      maxR[i] = running;
      if (obs.top < minTop) minTop = obs.top;
      if (obs.bottom > maxBottom) maxBottom = obs.bottom;
    }
    stripePrefixMaxRight[s] = maxR;
    stripeMinTop[s] = minTop;
    stripeMaxBottom[s] = maxBottom;
  }
  return {
    all,
    stripes,
    stripePrefixMaxRight,
    stripeMinTop,
    stripeMaxBottom,
    seenStamp: new Int32Array(all.length),
    stamp: 0,
  };
}

export function hasAnyVerticalBlocker(
  index: ObstacleSpatialIndex,
  x: number,
  y1: number,
  y2: number,
  skipNodeId1: string | null,
  skipNodeId2: string | null
): boolean {
  const minY = Math.min(y1, y2);
  const maxY = Math.max(y1, y2);
  const stripes = index.stripes;
  const prefixMaxRights = index.stripePrefixMaxRight;
  const stripeMinTop = index.stripeMinTop;
  const stripeMaxBottom = index.stripeMaxBottom;
  const lastStripe = stripes.length - 1;
  const s0 = Math.max(0, Math.min(lastStripe, minY >> Y_STRIPE_SHIFT));
  const s1 = Math.max(0, Math.min(lastStripe, maxY >> Y_STRIPE_SHIFT));

  for (let s = s0; s <= s1; s += 1) {
    if (
      maxY <= (stripeMinTop[s] as number) + OBSTACLE_PAD_Y ||
      minY >= (stripeMaxBottom[s] as number) - OBSTACLE_PAD_Y
    ) {
      continue;
    }
    const bucket = stripes[s];
    if (!bucket || bucket.length === 0) continue;
    const maxR = prefixMaxRights[s] as Float64Array;
    const bLen = bucket.length;
    if ((maxR[bLen - 1] as number) < x) {
      continue;
    }
    // Binary search for the first index whose prefixMaxRight >= x.
    let lo = 0;
    let hi = bLen - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((maxR[mid] as number) < x) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    for (let i = lo; i < bLen; i += 1) {
      const rect = bucket[i] as ObstacleRect;
      if (rect.left - OBSTACLE_PAD_X > x) {
        break;
      }
      if (
        x <= rect.right + OBSTACLE_PAD_X &&
        maxY > rect.top + OBSTACLE_PAD_Y &&
        minY < rect.bottom - OBSTACLE_PAD_Y
      ) {
        if (rect.kind === 'node' && (rect.ownerId === skipNodeId1 || rect.ownerId === skipNodeId2)) {
          continue;
        }
        return true;
      }
    }
  }
  return false;
}

export function hasAnyHorizontalBlocker(
  index: ObstacleSpatialIndex,
  x1: number,
  x2: number,
  y: number,
  skipNodeId1: string | null,
  skipNodeId2: string | null
): boolean {
  const minX = Math.min(x1, x2);
  const maxX = Math.max(x1, x2);
  const stripes = index.stripes;
  const lastStripe = stripes.length - 1;
  const s = Math.max(0, Math.min(lastStripe, y >> Y_STRIPE_SHIFT));
  if (
    y < (index.stripeMinTop[s] as number) - OBSTACLE_PAD_Y ||
    y > (index.stripeMaxBottom[s] as number) + OBSTACLE_PAD_Y
  ) {
    return false;
  }
  const bucket = stripes[s];
  if (!bucket || bucket.length === 0) {
    return false;
  }
  const maxR = index.stripePrefixMaxRight[s] as Float64Array;
  const bLen = bucket.length;
  if ((maxR[bLen - 1] as number) <= minX) {
    return false;
  }
  // Binary search for the first index whose prefixMaxRight > minX.
  let lo = 0;
  let hi = bLen - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((maxR[mid] as number) <= minX) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  for (let i = lo; i < bLen; i += 1) {
    const rect = bucket[i] as ObstacleRect;
    if (rect.left - OBSTACLE_PAD_X >= maxX) {
      break;
    }
    if (
      minX < rect.right + OBSTACLE_PAD_X &&
      y >= rect.top - OBSTACLE_PAD_Y &&
      y <= rect.bottom + OBSTACLE_PAD_Y
    ) {
      if (rect.kind === 'node' && (rect.ownerId === skipNodeId1 || rect.ownerId === skipNodeId2)) {
        continue;
      }
      return true;
    }
  }
  return false;
}

function hasAnyPolylineBlocker(
  index: ObstacleSpatialIndex,
  points: readonly DiagramPoint[],
  skipNodeId1: string | null,
  skipNodeId2: string | null
): boolean {
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (!a || !b) continue;
    if (a.x === b.x) {
      if (hasAnyVerticalBlocker(index, a.x, a.y, b.y, skipNodeId1, skipNodeId2)) {
        return true;
      }
    } else if (a.y === b.y) {
      if (hasAnyHorizontalBlocker(index, a.x, b.x, a.y, skipNodeId1, skipNodeId2)) {
        return true;
      }
    }
  }
  return false;
}

interface VerticalBlockerBounds {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

export function findVerticalBlockerBounds(
  index: ObstacleSpatialIndex,
  x: number,
  y1: number,
  y2: number,
  skipNodeId1: string | null,
  skipNodeId2: string | null
): VerticalBlockerBounds | null {
  const minY = Math.min(y1, y2);
  const maxY = Math.max(y1, y2);
  const stripes = index.stripes;
  const prefixMaxRights = index.stripePrefixMaxRight;
  const stripeMinTop = index.stripeMinTop;
  const stripeMaxBottom = index.stripeMaxBottom;
  const lastStripe = stripes.length - 1;
  const s0 = Math.max(0, Math.min(lastStripe, minY >> Y_STRIPE_SHIFT));
  const s1 = Math.max(0, Math.min(lastStripe, maxY >> Y_STRIPE_SHIFT));

  let found = false;
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;

  for (let s = s0; s <= s1; s += 1) {
    if (
      maxY <= (stripeMinTop[s] as number) + OBSTACLE_PAD_Y ||
      minY >= (stripeMaxBottom[s] as number) - OBSTACLE_PAD_Y
    ) {
      continue;
    }
    const bucket = stripes[s];
    if (!bucket || bucket.length === 0) continue;
    const maxR = prefixMaxRights[s] as Float64Array;
    const bLen = bucket.length;
    if ((maxR[bLen - 1] as number) < x) {
      continue;
    }
    let lo = 0;
    let hi = bLen - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((maxR[mid] as number) < x) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    for (let i = lo; i < bLen; i += 1) {
      const rect = bucket[i] as ObstacleRect;
      if (rect.left - OBSTACLE_PAD_X > x) {
        break;
      }
      if (
        x <= rect.right + OBSTACLE_PAD_X &&
        maxY > rect.top + OBSTACLE_PAD_Y &&
        minY < rect.bottom - OBSTACLE_PAD_Y
      ) {
        if (rect.kind === 'node' && (rect.ownerId === skipNodeId1 || rect.ownerId === skipNodeId2)) {
          continue;
        }
        found = true;
        if (rect.top < top) top = rect.top;
        if (rect.bottom > bottom) bottom = rect.bottom;
        if (rect.left < left) left = rect.left;
        if (rect.right > right) right = rect.right;
      }
    }
  }
  return found ? { top, bottom, left, right } : null;
}

export interface CorridorSpanIndex {
  readonly corridors: Int32Array;
  readonly maxObsRight: number;
}

export function getCorridorSpanIndex(
  spatialIndex: ObstacleSpatialIndex,
  y1: number,
  y2: number,
  maxContentX: number,
  cache: Map<number, CorridorSpanIndex>
): CorridorSpanIndex {
  const minY = Math.min(y1, y2);
  const maxY = Math.max(y1, y2);
  const stripes = spatialIndex.stripes;
  const numStripes = stripes.length;
  const lastStripe = numStripes - 1;
  const s0 = Math.max(0, Math.min(lastStripe, minY >> Y_STRIPE_SHIFT));
  const s1 = Math.max(0, Math.min(lastStripe, maxY >> Y_STRIPE_SHIFT));
  const cacheKey = s0 * numStripes + s1;
  const cached = cache.get(cacheKey);
  if (cached) {
    return cached;
  }

  let spanObstacles: readonly ObstacleRect[];
  let maxObsRight = maxContentX;
  if (s0 === s1) {
    spanObstacles = stripes[s0] ?? [];
    const maxR = spatialIndex.stripePrefixMaxRight[s0];
    if (maxR && maxR.length > 0) {
      const rightEdge = Number(maxR[maxR.length - 1]) - OBSTACLE_PAD_X;
      if (rightEdge > maxObsRight) maxObsRight = rightEdge;
    }
  } else {
    spatialIndex.stamp += 1;
    const stamp = spatialIndex.stamp;
    const seen = spatialIndex.seenStamp;
    const merged: ObstacleRect[] = [];
    for (let s = s0; s <= s1; s += 1) {
      const bucket = stripes[s];
      if (!bucket || bucket.length === 0) continue;
      const maxR = spatialIndex.stripePrefixMaxRight[s];
      if (maxR && maxR.length > 0) {
        const rightEdge = Number(maxR[maxR.length - 1]) - OBSTACLE_PAD_X;
        if (rightEdge > maxObsRight) maxObsRight = rightEdge;
      }
      for (const obs of bucket) {
        if (seen[obs.idx] === stamp) continue;
        seen[obs.idx] = stamp;
        merged.push(obs);
      }
    }
    merged.sort((a, b) => a.left - b.left || a.idx - b.idx);
    spanObstacles = merged;
  }

  const rawXs: number[] = [MIN_SAFE_CORRIDOR_X];
  const outerRightBase = Math.max(MIN_SAFE_CORRIDOR_X, Math.round(maxContentX + 16));
  for (let slot = 0; slot < 12; slot += 1) {
    rawXs.push(outerRightBase + slot * 10);
  }
  for (let i = 0; i < spanObstacles.length; i += 1) {
    const cur = spanObstacles[i] as ObstacleRect;
    const leftCand = Math.round(cur.left - 10);
    if (leftCand >= MIN_SAFE_CORRIDOR_X) {
      rawXs.push(leftCand);
    }
    const rightCand = Math.round(cur.right + 10);
    if (rightCand >= MIN_SAFE_CORRIDOR_X) {
      rawXs.push(rightCand);
    }
    if (i + 1 < spanObstacles.length) {
      const nxt = spanObstacles[i + 1] as ObstacleRect;
      if (nxt.left - cur.right >= 12) {
        const midCand = Math.round((cur.right + nxt.left) / 2);
        if (midCand >= MIN_SAFE_CORRIDOR_X) {
          rawXs.push(midCand);
        }
      }
    }
  }

  rawXs.sort((a, b) => a - b);
  let uniqueCount = 0;
  for (let i = 0; i < rawXs.length; i += 1) {
    const val = Number(rawXs[i]);
    if (uniqueCount === 0 || val !== Number(rawXs[uniqueCount - 1])) {
      rawXs[uniqueCount] = val;
      uniqueCount += 1;
    }
  }
  const corridors = new Int32Array(uniqueCount);
  for (let i = 0; i < uniqueCount; i += 1) {
    corridors[i] = Number(rawXs[i]);
  }

  const entry: CorridorSpanIndex = { corridors, maxObsRight };
  cache.set(cacheKey, entry);
  return entry;
}

export function findBestClearCorridor(
  corridors: Int32Array,
  preferredX: number,
  usedCorridorCounts: ReadonlyMap<number, number>,
  isClear: (candX: number) => boolean
): number | null {
  const n = corridors.length;
  if (n === 0) {
    return null;
  }
  // Binary search for the first index with corridors[idx] >= preferredX.
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (Number(corridors[mid]) < preferredX) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  let leftIdx = lo - 1;
  let rightIdx = lo;
  let bestX: number | null = null;
  let bestCost = Number.POSITIVE_INFINITY;

  while (leftIdx >= 0 || rightIdx < n) {
    let candX: number;
    let dist: number;
    if (leftIdx < 0) {
      candX = Number(corridors[rightIdx]);
      dist = candX - preferredX;
      rightIdx += 1;
    } else if (rightIdx >= n) {
      candX = Number(corridors[leftIdx]);
      dist = preferredX - candX;
      leftIdx -= 1;
    } else {
      const lx = Number(corridors[leftIdx]);
      const rx = Number(corridors[rightIdx]);
      const dL = preferredX - lx;
      const dR = rx - preferredX;
      // Break equal geometric distance ties left-first (smaller X wins tie-break).
      if (dL <= dR) {
        candX = lx;
        dist = dL;
        leftIdx -= 1;
      } else {
        candX = rx;
        dist = dR;
        rightIdx += 1;
      }
    }

    // Branch-and-bound: every remaining candidate has |x - preferredX| >= dist
    // and non-negative usage penalty, so no remaining candidate can beat bestCost.
    if (dist > bestCost) {
      break;
    }

    const usePenalty = (usedCorridorCounts.get(candX) ?? 0) * 14;
    const candCost = dist + usePenalty;
    if (candCost > bestCost || (candCost === bestCost && bestX !== null && candX >= bestX)) {
      continue;
    }

    if (isClear(candX)) {
      bestX = candX;
      bestCost = candCost;
      // If this clear candidate has zero usage penalty and is <= preferredX,
      // no remaining candidate can have lower cost or smaller X at equal cost.
      if (usePenalty === 0 && candX <= preferredX) {
        break;
      }
    }
  }

  return bestX;
}

function collapsePoints(raw: readonly DiagramPoint[]): DiagramPoint[] {
  const out: DiagramPoint[] = [];
  for (const pt of raw) {
    const rx = Math.round(pt.x);
    const ry = Math.round(pt.y);
    const len = out.length;
    if (len > 0) {
      const prev = out[len - 1];
      if (prev && prev.x === rx && prev.y === ry) {
        continue;
      }
      if (len > 1 && prev) {
        const prev2 = out[len - 2];
        if (prev2 && ((prev2.x === prev.x && prev.x === rx) || (prev2.y === prev.y && prev.y === ry))) {
          out[len - 1] = { x: rx, y: ry };
          continue;
        }
      }
    }
    out.push({ x: rx, y: ry });
  }
  return out;
}

function routeStemAroundObstacles(
  hubX: number,
  hubY: number,
  busY: number,
  rowBottomOfParentsY: number,
  preferredSideX: number,
  spatialIndex: ObstacleSpatialIndex,
  corridorSpanCache: Map<number, CorridorSpanIndex>,
  skipParent1: string | null,
  skipParent2: string | null,
  maxContentX: number,
  usedCorridorCounts: Map<number, number>
): DiagramPoint[] {
  const blockerBounds = findVerticalBlockerBounds(spatialIndex, hubX, hubY, busY, skipParent1, skipParent2);
  if (!blockerBounds) {
    const rx = Math.round(hubX);
    const ry1 = Math.round(hubY);
    const ry2 = Math.round(busY);
    return ry1 === ry2
      ? [{ x: rx, y: ry1 }]
      : [
          { x: rx, y: ry1 },
          { x: rx, y: ry2 },
        ];
  }

  const detourTopY = Math.round(Math.max(hubY + 4, Math.min(rowBottomOfParentsY + 8, blockerBounds.top - 8)));
  const detourBottomY = Math.round(Math.min(busY, blockerBounds.bottom + 8));

  const isStemCorridorClear = (candX: number): boolean =>
    !hasAnyVerticalBlocker(spatialIndex, candX, detourTopY, detourBottomY, skipParent1, skipParent2) &&
    !hasAnyHorizontalBlocker(spatialIndex, hubX, candX, detourTopY, skipParent1, skipParent2) &&
    !hasAnyHorizontalBlocker(spatialIndex, candX, hubX, detourBottomY, skipParent1, skipParent2);

  const primaryCandidates = [
    Math.round(blockerBounds.right + 10),
    Math.round(blockerBounds.left - 10),
    Math.round(blockerBounds.right + 18),
    Math.round(blockerBounds.left - 18),
  ];
  primaryCandidates.sort((a, b) => Math.abs(a - preferredSideX) - Math.abs(b - preferredSideX));

  let chosenX: number | null = null;
  for (let i = 0; i < primaryCandidates.length; i += 1) {
    const candX = primaryCandidates[i] as number;
    if (candX < MIN_SAFE_CORRIDOR_X) {
      continue;
    }
    if (isStemCorridorClear(candX)) {
      chosenX = candX;
      break;
    }
  }

  if (chosenX === null) {
    const corridorSpan = getCorridorSpanIndex(
      spatialIndex,
      detourTopY,
      detourBottomY,
      maxContentX,
      corridorSpanCache
    );
    chosenX =
      findBestClearCorridor(
        corridorSpan.corridors,
        preferredSideX,
        usedCorridorCounts,
        isStemCorridorClear
      ) ?? Math.round(maxContentX + 24);
  }

  usedCorridorCounts.set(chosenX, (usedCorridorCounts.get(chosenX) ?? 0) + 1);
  return collapsePoints([
    { x: hubX, y: hubY },
    { x: hubX, y: detourTopY },
    { x: chosenX, y: detourTopY },
    { x: chosenX, y: detourBottomY },
    { x: hubX, y: detourBottomY },
    { x: hubX, y: busY },
  ]);
}

function routeMultiGenDropThroughCorridors(
  busY: number,
  childCenterX: number,
  toY: number,
  childId: string,
  dummyChain: readonly DummyChainEntry[],
  itemXById: ReadonlyMap<string, number>,
  genBands: readonly DiagramGenBand[],
  spatialIndex: ObstacleSpatialIndex
): DiagramPoint[] | null {
  const corridorXs: number[] = [];
  for (let i = 0; i < dummyChain.length; i += 1) {
    const entry = dummyChain[i] as DummyChainEntry;
    const dummyLeft = itemXById.get(entry.dummyId);
    if (dummyLeft === undefined) {
      return null;
    }
    corridorXs.push(Math.round(dummyLeft + DUMMY_CHANNEL_WIDTH / 2));
  }
  const firstCorridorX = corridorXs[0];
  if (firstCorridorX === undefined) {
    return null;
  }

  const buildPathWithEntryY = (entryY: number): DiagramPoint[] => {
    const pts: DiagramPoint[] = [{ x: firstCorridorX, y: busY }];
    for (let i = 0; i < corridorXs.length - 1; i += 1) {
      const cx = corridorXs[i];
      const nx = corridorXs[i + 1];
      if (cx !== undefined && nx !== undefined && cx !== nx) {
        const entryA = dummyChain[i];
        const entryB = dummyChain[i + 1];
        const bandA = entryA ? genBands[entryA.layerIndex] : undefined;
        const bandB = entryB ? genBands[entryB.layerIndex] : undefined;
        const midChannelY =
          bandA && bandB
            ? Math.round((bandA.y + bandA.height + bandB.y) / 2)
            : Math.round((busY + entryY) / 2);
        pts.push({ x: cx, y: midChannelY }, { x: nx, y: midChannelY });
      }
    }
    const lastX = corridorXs[corridorXs.length - 1] ?? firstCorridorX;
    if (lastX !== childCenterX) {
      pts.push({ x: lastX, y: entryY }, { x: childCenterX, y: entryY });
    }
    pts.push({ x: childCenterX, y: toY });
    return collapsePoints(pts);
  };

  const entryCandidates = [
    Math.round(Math.max(busY, toY - 10)),
    Math.round(Math.max(busY, toY - 6)),
    Math.round(Math.max(busY, toY - 14)),
    Math.round(Math.max(busY, toY - 4)),
  ];

  for (let i = 0; i < entryCandidates.length; i += 1) {
    const candidate = buildPathWithEntryY(entryCandidates[i] as number);
    if (!hasAnyPolylineBlocker(spatialIndex, candidate, childId, null)) {
      return candidate;
    }
  }
  return null;
}

function routeChildDropAroundObstacles(
  dropX: number,
  targetX: number,
  busY: number,
  toY: number,
  childId: string,
  spatialIndex: ObstacleSpatialIndex,
  corridorSpanCache: Map<number, CorridorSpanIndex>,
  maxContentX: number,
  usedCorridorCounts: Map<number, number>
): DiagramPoint[] {
  if (dropX === targetX && !hasAnyVerticalBlocker(spatialIndex, dropX, busY, toY, childId, null)) {
    const rx = Math.round(dropX);
    const ry1 = Math.round(busY);
    const ry2 = Math.round(toY);
    return ry1 === ry2
      ? [{ x: rx, y: ry1 }]
      : [
          { x: rx, y: ry1 },
          { x: rx, y: ry2 },
        ];
  }

  const primaryReturnY = Math.round(Math.max(busY, toY - 10));
  const returnYCandidates = [
    primaryReturnY,
    Math.round(Math.max(busY, toY - 6)),
    Math.round(Math.max(busY, toY - 14)),
    Math.round(Math.max(busY, toY - 4)),
  ];

  const corridorSpan = getCorridorSpanIndex(
    spatialIndex,
    busY,
    primaryReturnY,
    maxContentX,
    corridorSpanCache
  );

  for (let i = 0; i < returnYCandidates.length; i += 1) {
    const returnY = returnYCandidates[i] as number;
    const chosenX = findBestClearCorridor(
      corridorSpan.corridors,
      targetX,
      usedCorridorCounts,
      (candX) =>
        !hasAnyVerticalBlocker(spatialIndex, candX, busY, returnY, childId, null) &&
        !hasAnyHorizontalBlocker(spatialIndex, dropX, candX, busY, childId, null) &&
        !hasAnyHorizontalBlocker(spatialIndex, candX, targetX, returnY, childId, null)
    );
    if (chosenX !== null) {
      usedCorridorCounts.set(chosenX, (usedCorridorCounts.get(chosenX) ?? 0) + 1);
      return collapsePoints([
        { x: dropX, y: busY },
        { x: chosenX, y: busY },
        { x: chosenX, y: returnY },
        { x: targetX, y: returnY },
        { x: targetX, y: toY },
      ]);
    }
  }

  // Guaranteed clear outer corridor past the rightmost obstacle in the band.
  const outerX = Math.round(corridorSpan.maxObsRight + 16 + (usedCorridorCounts.size % 6) * 8);
  const safeReturnY = primaryReturnY;
  usedCorridorCounts.set(outerX, (usedCorridorCounts.get(outerX) ?? 0) + 1);
  return collapsePoints([
    { x: dropX, y: busY },
    { x: outerX, y: busY },
    { x: outerX, y: safeReturnY },
    { x: targetX, y: safeReturnY },
    { x: targetX, y: toY },
  ]);
}

function computeUnitFootprint(
  model: ArchivalTreeModel,
  unit: TreeFamilyUnit,
  ports: ReadonlyMap<string, UnionPortSlot>
): UnitFootprintSize {
  const memberSpan =
    unit.orderedMemberIds.length * ARCHIVAL_NODE_W +
    Math.max(0, unit.orderedMemberIds.length - 1) * ARCHIVAL_SPOUSE_GAP;

  let minRelX = 0;
  let maxRelX = memberSpan;

  for (const unionId of unit.unionIds) {
    const union = model.unionsById.get(unionId);
    if (!union) {
      continue;
    }
    const portSlot = ports.get(union.id);
    if (!portSlot) {
      continue;
    }
    const hubRelX = portSlot.relativeX;
    const hasBusStem = union.visibleChildIds.length > 0;
    const lateralSide = resolveLateralAttachmentSide(unit, union.marriageOrder);
    const earlySide = lateralSide;

    if (union.earlyLossChildIds.length > 0) {
      const { stripWidth } = computeEarlyLossStripMetrics(union.earlyLossChildIds.length);
      const stripLeft = hasBusStem
        ? earlySide === 'right'
          ? hubRelX + LATERAL_STEM_GAP
          : hubRelX - LATERAL_STEM_GAP - stripWidth
        : Math.round(hubRelX - stripWidth / 2);
      const stripRight = stripLeft + stripWidth;
      if (stripLeft < minRelX) minRelX = stripLeft;
      if (stripRight > maxRelX) maxRelX = stripRight;
    }

    const totalCollateral = union.collapsedSiblingIds.length + union.hangingChildIds.length;
    if (totalCollateral > 0) {
      const toggleLabels = formatUnionOtherChildrenLabel({
        hiddenCount: union.collapsedSiblingIds.length,
        totalCollateralCount: totalCollateral,
        visibleChildCount: union.visibleChildIds.length,
        isExpanded: union.isExpanded,
        mode: model.effectiveMode,
      });
      const pillW = Math.max(168, Math.round(toggleLabels.compactLabel.length * 7.2 + 28));
      const placeToggleLaterally = hasBusStem && union.hangingChildIds.length === 0;
      const toggleSide =
        unit.unionIds.length === 1 && union.earlyLossChildIds.length > 0
          ? earlySide === 'right'
            ? 'left'
            : 'right'
          : lateralSide;
      const detourPad = hasBusStem && !placeToggleLaterally ? 14 : 0;
      const pillLeft = placeToggleLaterally
        ? toggleSide === 'right'
          ? hubRelX + LATERAL_STEM_GAP
          : hubRelX - LATERAL_STEM_GAP - pillW
        : Math.round(hubRelX - pillW / 2) - detourPad;
      const pillRight = placeToggleLaterally ? pillLeft + pillW : pillLeft + pillW + detourPad * 2;
      if (pillLeft < minRelX) minRelX = pillLeft;
      if (pillRight > maxRelX) maxRelX = pillRight;
    }

    if (union.hangingChildIds.length > 0) {
      const cols = union.hangingChildIds.length === 1 ? 1 : 2;
      const gridW = cols * ARCHIVAL_NODE_W + (cols === 2 ? ARCHIVAL_HANGING_COL_GAP : 0);
      const detourPad = hasBusStem ? 14 : 0;
      const gridLeft = Math.round(hubRelX - gridW / 2) - detourPad;
      const gridRight = Math.round(hubRelX + gridW / 2) + detourPad;
      if (gridLeft < minRelX) minRelX = gridLeft;
      if (gridRight > maxRelX) maxRelX = gridRight;
    }
  }

  return {
    width: maxRelX - minRelX,
    memberOffsetX: -minRelX,
  };
}

function buildOrthogonalBuses(params: {
  readonly model: ArchivalTreeModel;
  readonly hubByUnionId: ReadonlyMap<string, DiagramUnionHub>;
  readonly byId: ReadonlyMap<string, DiagramPlacedNode>;
  readonly genBands: readonly DiagramGenBand[];
  readonly genBandIdxByGen: ReadonlyMap<number, number>;
  readonly spatialIndex: ObstacleSpatialIndex;
  readonly maxContentX: number;
  readonly dummyChainsByEdgeKey: ReadonlyMap<string, readonly DummyChainEntry[]>;
  readonly itemXById: ReadonlyMap<string, number>;
}): DiagramOrthogonalBus[] {
  const {
    model,
    hubByUnionId,
    byId,
    genBands,
    genBandIdxByGen,
    spatialIndex,
    maxContentX,
    dummyChainsByEdgeKey,
    itemXById,
  } = params;
  const draftsByGen = new Map<number, BusDraft[]>();
  const orderedGens: number[] = [];
  const hasDummyChains = dummyChainsByEdgeKey.size > 0;

  for (let uIdx = 0; uIdx < model.unions.length; uIdx += 1) {
    const union = model.unions[uIdx] as ArchivalTreeModel['unions'][number];
    if (union.visibleChildIds.length === 0) {
      continue;
    }
    const hub = hubByUnionId.get(union.id);
    if (!hub) {
      continue;
    }

    const rawDrops: RawBusDrop[] = [];
    let minChildTopY = Number.POSITIVE_INFINITY;
    let sumChildX = 0;
    let railMinX = hub.x;
    let railMaxX = hub.x;
    let anyDirectDrop = false;

    const visibleChildIds = union.visibleChildIds;
    for (let cIdx = 0; cIdx < visibleChildIds.length; cIdx += 1) {
      const cid = visibleChildIds[cIdx] as string;
      const childNode = byId.get(cid);
      if (!childNode) {
        continue;
      }
      const childCenterX = Math.round(childNode.x + childNode.width / 2);
      const dummyChain = hasDummyChains
        ? dummyChainsByEdgeKey.get(makeLayeredEdgeKey(union.id, cid))
        : undefined;
      let railAttachX = childCenterX;
      const firstDummy = dummyChain?.[0];
      if (firstDummy) {
        const firstDummyLeft = itemXById.get(firstDummy.dummyId);
        if (firstDummyLeft !== undefined) {
          railAttachX = Math.round(firstDummyLeft + DUMMY_CHANNEL_WIDTH / 2);
        }
      }

      rawDrops.push({
        childId: cid,
        railAttachX,
        childCenterX,
        toY: childNode.y,
        isDirect: childNode.isDirect,
        dummyChain,
      });
      sumChildX += childCenterX;
      if (childNode.y < minChildTopY) minChildTopY = childNode.y;
      if (railAttachX < railMinX) railMinX = railAttachX;
      if (railAttachX > railMaxX) railMaxX = railAttachX;
      if (childNode.isDirect) anyDirectDrop = true;
    }

    if (rawDrops.length === 0) {
      continue;
    }

    let bucket = draftsByGen.get(union.gen);
    if (!bucket) {
      bucket = [];
      draftsByGen.set(union.gen, bucket);
      orderedGens.push(union.gen);
    }
    bucket.push({
      union,
      hub,
      rawDrops,
      minChildTopY,
      meanChildX: sumChildX / rawDrops.length,
      railMinX,
      railMaxX,
      anyDirectDrop,
    });
  }

  const buses: DiagramOrthogonalBus[] = [];
  const usedCorridorCounts = new Map<number, number>();
  const corridorSpanCache = new Map<number, CorridorSpanIndex>();

  for (let gOrderIdx = 0; gOrderIdx < orderedGens.length; gOrderIdx += 1) {
    const gen = orderedGens[gOrderIdx] as number;
    const drafts = draftsByGen.get(gen);
    if (!drafts || drafts.length === 0) {
      continue;
    }

    const draftCount = drafts.length;
    const genBandIdx = genBandIdxByGen.get(gen) ?? -1;
    const genBand = genBandIdx >= 0 ? genBands[genBandIdx] : undefined;
    const nextBand = genBandIdx >= 0 ? genBands[genBandIdx + 1] : undefined;

    let orderedDrafts: readonly BusDraft[];
    let orderedTrackIndices: readonly number[] | null = null;
    if (draftCount === 1) {
      orderedDrafts = drafts;
    } else {
      const draftById = new Map<string, BusDraft>();
      const constraintInputs: BusConstraintInput[] = new Array(draftCount);
      for (let dIdx = 0; dIdx < draftCount; dIdx += 1) {
        const d = drafts[dIdx] as BusDraft;
        draftById.set(d.union.id, d);
        const dropLen = d.rawDrops.length;
        const dropXs: number[] = new Array(dropLen);
        for (let k = 0; k < dropLen; k += 1) {
          dropXs[k] = (d.rawDrops[k] as RawBusDrop).railAttachX;
        }
        constraintInputs[dIdx] = {
          id: d.union.id,
          hubX: d.hub.x,
          dropXs,
          railMinX: d.railMinX,
          railMaxX: d.railMaxX,
        };
      }
      const trackAssignments = assignBusTracksWithConstraintGraph(constraintInputs);
      const nextDrafts: BusDraft[] = [];
      const nextTracks: number[] = [];
      for (let aIdx = 0; aIdx < trackAssignments.length; aIdx += 1) {
        const assignment = trackAssignments[aIdx] as (typeof trackAssignments)[number];
        const draft = draftById.get(assignment.id);
        if (draft) {
          nextDrafts.push(draft);
          nextTracks.push(assignment.trackIndex);
        }
      }
      orderedDrafts = nextDrafts;
      orderedTrackIndices = nextTracks;
    }

    for (let oIdx = 0; oIdx < orderedDrafts.length; oIdx += 1) {
      const draft = orderedDrafts[oIdx] as BusDraft;
      const trackIndex = orderedTrackIndices ? (orderedTrackIndices[oIdx] as number) : 0;
      const { union, hub, rawDrops, minChildTopY, meanChildX, railMinX, railMaxX, anyDirectDrop } = draft;

      const channelStartY = genBand ? genBand.y + genBand.height + CHANNEL_TOP_MARGIN : hub.y + 32;
      const rawBusY = channelStartY + trackIndex * BUS_LANE_SPACING;
      const channelCapY = nextBand
        ? Math.min(minChildTopY - CHANNEL_BOTTOM_MARGIN, nextBand.y - CHANNEL_BOTTOM_MARGIN)
        : minChildTopY - CHANNEL_BOTTOM_MARGIN;
      const busY = Math.round(Math.min(channelCapY, Math.max(hub.y + 20, rawBusY)));

      const rowBottomOfParentsY = genBand ? genBand.y + ARCHIVAL_NODE_H : hub.y + ARCHIVAL_NODE_H / 2;

      const stemPoints = routeStemAroundObstacles(
        hub.x,
        hub.y + 8,
        busY,
        rowBottomOfParentsY,
        meanChildX,
        spatialIndex,
        corridorSpanCache,
        union.primaryPartnerId,
        union.secondaryPartnerId,
        maxContentX,
        usedCorridorCounts
      );

      const dropCount = rawDrops.length;
      const childDrops: DiagramOrthogonalDrop[] = new Array(dropCount);
      const childIds: string[] = new Array(dropCount);
      for (let dIdx = 0; dIdx < dropCount; dIdx += 1) {
        const drop = rawDrops[dIdx] as RawBusDrop;
        childIds[dIdx] = drop.childId;
        let points: DiagramPoint[] | null = null;
        if (drop.dummyChain && drop.dummyChain.length > 0) {
          points = routeMultiGenDropThroughCorridors(
            busY,
            drop.childCenterX,
            drop.toY,
            drop.childId,
            drop.dummyChain,
            itemXById,
            genBands,
            spatialIndex
          );
        }
        if (!points) {
          points = routeChildDropAroundObstacles(
            drop.railAttachX,
            drop.childCenterX,
            busY,
            drop.toY,
            drop.childId,
            spatialIndex,
            corridorSpanCache,
            maxContentX,
            usedCorridorCounts
          );
        }
        childDrops[dIdx] = {
          childId: drop.childId,
          x: drop.railAttachX,
          toY: drop.toY,
          isDirect: drop.isDirect,
          points,
        };
      }

      buses.push({
        unionId: union.id,
        parentIds: union.partnerIds,
        childIds,
        isDirect: union.isDirect && anyDirectDrop,
        hubX: hub.x,
        hubY: hub.y + 8,
        busY,
        railMinX,
        railMaxX,
        stemPoints,
        childDrops,
      });
    }
  }

  return buses;
}

function computeDiagramBounds(
  leftPad: number,
  maxRightX: number,
  cursorY: number,
  nodes: readonly DiagramPlacedNode[],
  earlyLossStrips: readonly DiagramEarlyLossStrip[],
  siblingToggles: readonly DiagramSiblingToggle[],
  buses: readonly DiagramOrthogonalBus[]
): DiagramBounds {
  let minX = 0;
  let maxX = maxRightX + leftPad;
  let maxY = cursorY + 32;

  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i] as DiagramPlacedNode;
    if (n.x + n.width + 64 > maxX) maxX = n.x + n.width + 64;
    if (n.y + n.height + 64 > maxY) maxY = n.y + n.height + 64;
    if (n.x - 40 < minX) minX = n.x - 40;
  }
  for (let i = 0; i < earlyLossStrips.length; i += 1) {
    const s = earlyLossStrips[i] as DiagramEarlyLossStrip;
    if (s.x + s.width + 48 > maxX) maxX = s.x + s.width + 48;
    if (s.y + s.height + 48 > maxY) maxY = s.y + s.height + 48;
  }
  for (let i = 0; i < siblingToggles.length; i += 1) {
    const t = siblingToggles[i] as DiagramSiblingToggle;
    if (t.x + t.width + 48 > maxX) maxX = t.x + t.width + 48;
    if (t.y + t.height + 48 > maxY) maxY = t.y + t.height + 48;
  }
  for (let i = 0; i < buses.length; i += 1) {
    const b = buses[i] as DiagramOrthogonalBus;
    const stems = b.stemPoints;
    for (let s = 0; s < stems.length; s += 1) {
      const px = (stems[s] as DiagramPoint).x + 32;
      if (px > maxX) maxX = px;
    }
    const drops = b.childDrops;
    for (let d = 0; d < drops.length; d += 1) {
      const pts = (drops[d] as DiagramOrthogonalDrop).points;
      for (let p = 0; p < pts.length; p += 1) {
        const px = (pts[p] as DiagramPoint).x + 32;
        if (px > maxX) maxX = px;
      }
    }
  }

  return {
    minX: Math.min(0, Math.round(minX)),
    maxX: Math.max(640, Math.round(maxX)),
    minY: 0,
    maxY: Math.max(420, Math.round(maxY)),
  };
}

interface PlacedAttachmentRect {
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
}

function resolveAttachmentTopY(
  unitPlacedRects: readonly PlacedAttachmentRect[] | null,
  left: number,
  right: number,
  baseTopY: number
): number {
  let y = baseTopY;
  if (!unitPlacedRects) {
    return y;
  }
  for (let i = 0; i < unitPlacedRects.length; i += 1) {
    const prior = unitPlacedRects[i] as PlacedAttachmentRect;
    if (left < prior.right + 14 && right > prior.left - 14 && prior.bottom + 14 > y) {
      y = prior.bottom + 14;
    }
  }
  return y;
}

export const EMPTY_DIAGRAM_LAYOUT: ArchivalDiagramLayout = Object.freeze({
  nodes: Object.freeze([]),
  byId: new Map(),
  hubs: Object.freeze([]),
  buses: Object.freeze([]),
  hangingRails: Object.freeze([]),
  siblingToggles: Object.freeze([]),
  earlyLossStrips: Object.freeze([]),
  genBands: Object.freeze([]),
  bounds: Object.freeze({ minX: 0, maxX: 960, minY: 0, maxY: 600 }),
});

export function computeArchivalDiagramLayout(model: ArchivalTreeModel): ArchivalDiagramLayout {
  const numGens = model.generations.length;
  if (numGens === 0) {
    return EMPTY_DIAGRAM_LAYOUT;
  }

  const leftPad = 148;
  const topPad = 48;

  // 1-3: Fixed marriage ports + multi-gen dummy channels + crossing minimization + couple orientation + Brandes-Kopf + PAVA X placement.
  const rawGraph = buildLayeredGraphForLayout(model, computeUnitFootprint);
  let layeredGraph = minimizeLayeredCrossings(rawGraph);
  const oriented = orientCouplesTowardParents(model, layeredGraph);
  if (oriented.flippedCount > 0) {
    layeredGraph = applyOrientedCouplesAndPolish(
      oriented.model,
      layeredGraph,
      oriented.flippedUnitIds,
      computeUnitFootprint
    );
  }
  const { flatX, dummyXById } = assignBrandesKopfXIndexed(layeredGraph, leftPad);
  const portByUnionId = layeredGraph.portByUnionId;

  const activeBusCountByGen = new Map<number, number>();
  for (const union of model.unions) {
    if (union.visibleChildIds.length > 0) {
      activeBusCountByGen.set(union.gen, (activeBusCountByGen.get(union.gen) ?? 0) + 1);
    }
  }

  const nodes: DiagramPlacedNode[] = [];
  const byId = new Map<string, DiagramPlacedNode>();
  const hubs: DiagramUnionHub[] = [];
  const hubByUnionId = new Map<string, DiagramUnionHub>();
  const hangingRails: DiagramHangingGridRail[] = [];
  const siblingToggles: DiagramSiblingToggle[] = [];
  const earlyLossStrips: DiagramEarlyLossStrip[] = [];
  const genBands: DiagramGenBand[] = new Array(numGens);
  const genBandIdxByGen = new Map<number, number>();

  let cursorY = topPad;
  let maxRightX = leftPad;
  let itemCursor = 0;

  for (let gIdx = 0; gIdx < numGens; gIdx += 1) {
    const g = model.generations[gIdx] as ArchivalTreeModel['generations'][number];
    const layerItems = layeredGraph.layers[gIdx] ?? [];
    const rowTopY = cursorY;
    let rowBottomY = rowTopY + ARCHIVAL_NODE_H;

    for (let li = 0; li < layerItems.length; li += 1) {
      const layerItem = layerItems[li] as (typeof layerItems)[number];
      const itemLeftX = flatX[itemCursor] ?? leftPad;
      itemCursor += 1;
      if (itemLeftX + layerItem.width > maxRightX) {
        maxRightX = itemLeftX + layerItem.width;
      }
      if (layerItem.kind === 'dummy') {
        continue;
      }

      const unit = layerItem.unit;
      const memberStartX = itemLeftX + layerItem.memberOffsetX;
      const unitPorts = portByUnionId ?? layeredGraph.portsByUnitId.get(unit.id);

      const memberIds = unit.orderedMemberIds;
      for (let idx = 0; idx < memberIds.length; idx += 1) {
        const pid = memberIds[idx] as string;
        const person = model.peopleById.get(pid);
        if (!person) {
          continue;
        }
        const placed: DiagramPlacedNode = {
          person,
          x: Math.round(memberStartX + idx * (ARCHIVAL_NODE_W + ARCHIVAL_SPOUSE_GAP)),
          y: Math.round(rowTopY),
          width: ARCHIVAL_NODE_W,
          height: ARCHIVAL_NODE_H,
          gen: g.gen,
          isDirect: model.directPersonIds.has(pid),
          placement: 'rank',
          unionId: null,
        };
        nodes.push(placed);
        byId.set(pid, placed);
      }

      let unitPlacedRects: PlacedAttachmentRect[] | null = null;
      let priorHangingBottomY: number | null = null;
      const unitUnionIds = unit.unionIds;
      for (let uIdx = 0; uIdx < unitUnionIds.length; uIdx += 1) {
        const union = model.unionsById.get(unitUnionIds[uIdx] as string);
        if (!union) {
          continue;
        }
        const primaryNode = byId.get(union.primaryPartnerId);
        if (!primaryNode) {
          continue;
        }
        const portSlot = unitPorts?.get(union.id);
        const secondaryNode = union.secondaryPartnerId ? byId.get(union.secondaryPartnerId) : undefined;

        let hub: DiagramUnionHub;
        if (portSlot?.isCouple && secondaryNode) {
          const midX = Math.round(memberStartX + portSlot.relativeX);
          const midY = Math.round(rowTopY + ARCHIVAL_NODE_H / 2);
          hub = {
            union,
            x: midX,
            y: midY,
            leftPartnerId: portSlot.leftPartnerId,
            rightPartnerId: portSlot.rightPartnerId,
            connectorY: midY,
            leftX: Math.round(memberStartX + portSlot.leftRelX),
            rightX: Math.round(memberStartX + portSlot.rightRelX),
          };
        } else {
          const midX = portSlot
            ? Math.round(memberStartX + portSlot.relativeX)
            : Math.round(primaryNode.x + primaryNode.width / 2);
          const midY = Math.round(rowTopY + ARCHIVAL_NODE_H + 10);
          hub = {
            union,
            x: midX,
            y: midY,
            leftPartnerId: primaryNode.person.id,
            rightPartnerId: null,
            connectorY: midY,
            leftX: midX,
            rightX: midX,
          };
        }

        hubs.push(hub);
        hubByUnionId.set(union.id, hub);
        if (hub.y + 10 > rowBottomY) {
          rowBottomY = hub.y + 10;
        }

        const hasEarlyLoss = union.earlyLossChildIds.length > 0;
        const totalCollateral = union.collapsedSiblingIds.length + union.hangingChildIds.length;
        const hasHanging = union.hangingChildIds.length > 0;
        if (!hasEarlyLoss && totalCollateral === 0 && !hasHanging) {
          continue;
        }

        const hasBusStem = union.visibleChildIds.length > 0;
        const lateralSide = resolveLateralAttachmentSide(unit, union.marriageOrder);
        const baseAttachmentY = rowTopY + ARCHIVAL_NODE_H + 16;
        let centeredAttachmentY = baseAttachmentY;
        if (priorHangingBottomY !== null && hasHanging) {
          centeredAttachmentY = Math.max(centeredAttachmentY, priorHangingBottomY + 18);
        }
        let centeredStemFromY = hub.y + 8;

        if (hasEarlyLoss) {
          const metrics = computeEarlyLossStripMetrics(union.earlyLossChildIds.length);
          const { chipsPerRow, chipWidth, stripWidth: stripW, stripHeight: stripH } = metrics;
          const stripX = hasBusStem
            ? lateralSide === 'right'
              ? Math.round(hub.x + LATERAL_STEM_GAP)
              : Math.round(hub.x - LATERAL_STEM_GAP - stripW)
            : Math.round(hub.x - stripW / 2);
          const stripY = Math.round(
            resolveAttachmentTopY(unitPlacedRects, stripX, stripX + stripW, baseAttachmentY)
          );

          const chips: DiagramEarlyLossChip[] = [];
          for (let cIdx = 0; cIdx < union.earlyLossChildIds.length; cIdx += 1) {
            const cid = union.earlyLossChildIds[cIdx] as string;
            const child = model.peopleById.get(cid);
            if (!child) {
              continue;
            }
            const col = cIdx % chipsPerRow;
            const row = Math.floor(cIdx / chipsPerRow);
            chips.push({
              person: child,
              unionId: union.id,
              x: stripX + EARLY_STRIP_PAD_X + col * (chipWidth + EARLY_CHIP_GAP),
              y: stripY + 20 + row * (ARCHIVAL_EARLY_CHIP_H + 6),
              width: chipWidth,
              height: ARCHIVAL_EARLY_CHIP_H,
            });
          }

          earlyLossStrips.push({
            unionId: union.id,
            parentIds: union.partnerIds,
            x: stripX,
            y: stripY,
            width: stripW,
            height: stripH,
            stemFromX: hub.x,
            stemFromY: hub.y + 8,
            chips,
          });
          if (!unitPlacedRects) unitPlacedRects = [];
          unitPlacedRects.push({ left: stripX, right: stripX + stripW, bottom: stripY + stripH });
          if (!hasBusStem) {
            centeredStemFromY = stripY + stripH;
            centeredAttachmentY = Math.max(centeredAttachmentY, stripY + stripH + ARCHIVAL_EARLY_STRIP_GAP);
          }
          if (stripY + stripH > rowBottomY) rowBottomY = stripY + stripH;
        }

        if (totalCollateral > 0) {
          const toggleLabels = formatUnionOtherChildrenLabel({
            hiddenCount: union.collapsedSiblingIds.length,
            totalCollateralCount: totalCollateral,
            visibleChildCount: union.visibleChildIds.length,
            isExpanded: union.isExpanded,
            mode: model.effectiveMode,
          });
          const pillW = Math.max(168, Math.round(toggleLabels.compactLabel.length * 7.2 + 28));
          const pillH = 28;
          const placeToggleLaterally = hasBusStem && !hasHanging;
          const toggleSide =
            unitUnionIds.length === 1 && hasEarlyLoss
              ? lateralSide === 'right'
                ? 'left'
                : 'right'
              : lateralSide;
          const pillX = placeToggleLaterally
            ? toggleSide === 'right'
              ? Math.round(hub.x + LATERAL_STEM_GAP)
              : Math.round(hub.x - LATERAL_STEM_GAP - pillW)
            : Math.round(hub.x - pillW / 2);
          const pillBaseY = placeToggleLaterally ? baseAttachmentY : centeredAttachmentY;
          const pillY = Math.round(resolveAttachmentTopY(unitPlacedRects, pillX, pillX + pillW, pillBaseY));
          siblingToggles.push({
            unionId: union.id,
            parentIds: union.partnerIds,
            x: pillX,
            y: pillY,
            width: pillW,
            height: pillH,
            stemFromX: hub.x,
            stemFromY: placeToggleLaterally ? hub.y + 8 : centeredStemFromY,
            hiddenCount: union.collapsedSiblingIds.length,
            totalCollateralCount: totalCollateral,
            visibleChildCount: union.visibleChildIds.length,
            mode: model.effectiveMode,
            isExpanded: union.isExpanded,
            isDirect: union.isDirect,
          });
          if (!unitPlacedRects) unitPlacedRects = [];
          unitPlacedRects.push({ left: pillX, right: pillX + pillW, bottom: pillY + pillH });
          if (!placeToggleLaterally) {
            centeredStemFromY = pillY + pillH;
            centeredAttachmentY = pillY + pillH + 12;
          }
          if (pillY + pillH > rowBottomY) rowBottomY = pillY + pillH;
        }

        if (hasHanging) {
          const cols = union.hangingChildIds.length === 1 ? 1 : 2;
          const spineX = hub.x;
          const gridW = cols * ARCHIVAL_NODE_W + (cols === 2 ? ARCHIVAL_HANGING_COL_GAP : 0);
          const gridTopY = Math.round(
            resolveAttachmentTopY(
              unitPlacedRects,
              spineX - gridW / 2,
              spineX + gridW / 2,
              centeredAttachmentY
            )
          );
          const ticks: {
            childId: string;
            y: number;
            side: 'left' | 'right';
            toX: number;
          }[] = [];
          let maxGridY = gridTopY;
          let maxTickY = gridTopY;

          for (let hIdx = 0; hIdx < union.hangingChildIds.length; hIdx += 1) {
            const cid = union.hangingChildIds[hIdx] as string;
            const child = model.peopleById.get(cid);
            if (!child) {
              continue;
            }
            const col = cols === 1 ? 0 : hIdx % 2;
            const row = cols === 1 ? hIdx : Math.floor(hIdx / 2);
            const y = gridTopY + row * (ARCHIVAL_NODE_H + ARCHIVAL_HANGING_ROW_GAP);
            const x =
              cols === 1
                ? Math.round(spineX - ARCHIVAL_NODE_W / 2)
                : col === 0
                  ? Math.round(spineX - ARCHIVAL_HANGING_COL_GAP / 2 - ARCHIVAL_NODE_W)
                  : Math.round(spineX + ARCHIVAL_HANGING_COL_GAP / 2);

            const placed: DiagramPlacedNode = {
              person: child,
              x,
              y,
              width: ARCHIVAL_NODE_W,
              height: ARCHIVAL_NODE_H,
              gen: g.gen + 1,
              isDirect: false,
              placement: 'hanging',
              unionId: union.id,
            };
            nodes.push(placed);
            byId.set(cid, placed);

            const tickY = Math.round(y + ARCHIVAL_NODE_H / 2);
            if (cols === 2) {
              ticks.push({
                childId: cid,
                y: tickY,
                side: col === 0 ? 'left' : 'right',
                toX: col === 0 ? x + ARCHIVAL_NODE_W : x,
              });
              if (tickY > maxTickY) maxTickY = tickY;
            }
            if (y + ARCHIVAL_NODE_H > maxGridY) maxGridY = y + ARCHIVAL_NODE_H;
          }

          hangingRails.push({
            unionId: union.id,
            parentIds: union.partnerIds,
            childIds: union.hangingChildIds,
            spineX,
            topY: centeredStemFromY,
            bottomY: ticks.length > 0 ? maxTickY : gridTopY,
            ticks,
          });
          if (!unitPlacedRects) unitPlacedRects = [];
          unitPlacedRects.push({
            left: spineX - gridW / 2,
            right: spineX + gridW / 2,
            bottom: maxGridY,
          });
          priorHangingBottomY = maxGridY;
          if (maxGridY > rowBottomY) rowBottomY = maxGridY;
        }
      }
    }

    const activeBusCount = activeBusCountByGen.get(g.gen) ?? 0;
    const neededChannelHeight =
      activeBusCount > 0
        ? CHANNEL_TOP_MARGIN + Math.max(0, activeBusCount - 1) * BUS_LANE_SPACING + CHANNEL_BOTTOM_MARGIN
        : ARCHIVAL_GEN_MIN_GAP;
    const channelHeight = Math.max(ARCHIVAL_GEN_MIN_GAP, neededChannelHeight);

    const band: DiagramGenBand = {
      gen: g.gen,
      y: rowTopY,
      height: rowBottomY - rowTopY,
      label: g.label,
      yearRange: g.yearRange,
    };
    genBands[gIdx] = band;
    genBandIdxByGen.set(g.gen, gIdx);

    cursorY = rowBottomY + channelHeight;
  }

  const totalObstacles = nodes.length + earlyLossStrips.length + siblingToggles.length;
  const allObstacles = new Array<ObstacleRect>(totalObstacles);
  let maxContentX = maxRightX;
  let maxObstacleY = cursorY;
  let oCursor = 0;

  for (const n of nodes) {
    const right = n.x + n.width;
    const bottom = n.y + n.height;
    if (right > maxContentX) maxContentX = right;
    if (bottom > maxObstacleY) maxObstacleY = bottom;
    allObstacles[oCursor] = {
      idx: oCursor,
      left: n.x,
      right,
      top: n.y,
      bottom,
      ownerId: n.person.id,
      kind: 'node',
    };
    oCursor += 1;
  }
  for (const s of earlyLossStrips) {
    const right = s.x + s.width;
    const bottom = s.y + s.height;
    if (right > maxContentX) maxContentX = right;
    if (bottom > maxObstacleY) maxObstacleY = bottom;
    allObstacles[oCursor] = {
      idx: oCursor,
      left: s.x,
      right,
      top: s.y,
      bottom,
      ownerId: s.unionId,
      kind: 'early_strip',
    };
    oCursor += 1;
  }
  for (const t of siblingToggles) {
    const right = t.x + t.width;
    const bottom = t.y + t.height;
    if (right > maxContentX) maxContentX = right;
    if (bottom > maxObstacleY) maxObstacleY = bottom;
    allObstacles[oCursor] = {
      idx: oCursor,
      left: t.x,
      right,
      top: t.y,
      bottom,
      ownerId: t.unionId,
      kind: 'sibling_toggle',
    };
    oCursor += 1;
  }

  const spatialIndex = buildObstacleSpatialIndex(allObstacles, maxObstacleY);

  const buses = buildOrthogonalBuses({
    model,
    hubByUnionId,
    byId,
    genBands,
    genBandIdxByGen,
    spatialIndex,
    maxContentX,
    dummyChainsByEdgeKey: layeredGraph.dummyChainsByEdgeKey,
    itemXById: dummyXById,
  });
  const bounds = computeDiagramBounds(
    leftPad,
    maxRightX,
    cursorY,
    nodes,
    earlyLossStrips,
    siblingToggles,
    buses
  );

  return {
    nodes,
    byId,
    hubs,
    buses,
    hangingRails,
    siblingToggles,
    earlyLossStrips,
    genBands,
    bounds,
  };
}
