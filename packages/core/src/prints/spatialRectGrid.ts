import { type RectBox, rectsOverlap } from './svgHelpers.js';

export interface SpatialRectEntry extends RectBox {
  readonly id: number;
  readonly personId?: string | undefined;
}

const CELL_KEY_OFFSET = 32768;
const CELL_KEY_STRIDE = 65536;

function cellKey(cx: number, cy: number): number {
  return (cx + CELL_KEY_OFFSET) * CELL_KEY_STRIDE + (cy + CELL_KEY_OFFSET);
}

/**
 * Uniform 2D spatial hash grid for fast rectangle overlap and minimum-separation queries.
 * Uses monotonic query stamps to deduplicate multi-cell rectangles without allocating a Set per query.
 */
export class SpatialRectGrid {
  readonly cellSize: number;
  private readonly invCellSize: number;
  private readonly cells = new Map<number, SpatialRectEntry[]>();
  private readonly visitedStamp: number[] = [];
  private stamp = 0;
  private entryCount = 0;
  private gridMinCx = Infinity;
  private gridMaxCx = -Infinity;
  private gridMinCy = Infinity;
  private gridMaxCy = -Infinity;

  constructor(cellSize = 64) {
    this.cellSize = cellSize;
    this.invCellSize = 1 / cellSize;
  }

  get size(): number {
    return this.entryCount;
  }

  insert(rect: RectBox, personId?: string): void {
    const id = this.entryCount;
    this.entryCount += 1;
    this.visitedStamp.push(0);

    const entry: SpatialRectEntry = {
      id,
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      personId,
    };

    const minCx = Math.floor(rect.left * this.invCellSize);
    const maxCx = Math.floor(rect.right * this.invCellSize);
    const minCy = Math.floor(rect.top * this.invCellSize);
    const maxCy = Math.floor(rect.bottom * this.invCellSize);

    if (minCx < this.gridMinCx) this.gridMinCx = minCx;
    if (maxCx > this.gridMaxCx) this.gridMaxCx = maxCx;
    if (minCy < this.gridMinCy) this.gridMinCy = minCy;
    if (maxCy > this.gridMaxCy) this.gridMaxCy = maxCy;

    for (let cy = minCy; cy <= maxCy; cy += 1) {
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        const key = cellKey(cx, cy);
        let bucket = this.cells.get(key);
        if (!bucket) {
          bucket = [];
          this.cells.set(key, bucket);
        }
        bucket.push(entry);
      }
    }
  }

  private nextStamp(): number {
    this.stamp += 1;
    if (this.stamp >= 0x7fffffff) {
      this.visitedStamp.fill(0);
      this.stamp = 1;
    }
    return this.stamp;
  }

  hasOverlap(box: RectBox, pad: number, ignorePersonId?: string): boolean {
    if (this.entryCount === 0) {
      return false;
    }

    const minCx = Math.floor((box.left - pad) * this.invCellSize);
    const maxCx = Math.floor((box.right + pad) * this.invCellSize);
    const minCy = Math.floor((box.top - pad) * this.invCellSize);
    const maxCy = Math.floor((box.bottom + pad) * this.invCellSize);

    if (
      maxCx < this.gridMinCx ||
      minCx > this.gridMaxCx ||
      maxCy < this.gridMinCy ||
      minCy > this.gridMaxCy
    ) {
      return false;
    }

    const queryStamp = this.nextStamp();
    const clampedMinCx = Math.max(minCx, this.gridMinCx);
    const clampedMaxCx = Math.min(maxCx, this.gridMaxCx);
    const clampedMinCy = Math.max(minCy, this.gridMinCy);
    const clampedMaxCy = Math.min(maxCy, this.gridMaxCy);

    for (let cy = clampedMinCy; cy <= clampedMaxCy; cy += 1) {
      for (let cx = clampedMinCx; cx <= clampedMaxCx; cx += 1) {
        const bucket = this.cells.get(cellKey(cx, cy));
        if (!bucket) {
          continue;
        }
        for (let i = 0; i < bucket.length; i += 1) {
          const r = bucket[i] as SpatialRectEntry;
          if (this.visitedStamp[r.id] === queryStamp) {
            continue;
          }
          this.visitedStamp[r.id] = queryStamp;
          if (ignorePersonId && r.personId === ignorePersonId) {
            continue;
          }
          if (rectsOverlap(box, r, pad)) {
            return true;
          }
        }
      }
    }

    return false;
  }

  minSeparation(box: RectBox, ignorePersonId?: string): number {
    if (this.entryCount === 0) {
      return Infinity;
    }

    const baseMinCx = Math.floor(box.left * this.invCellSize);
    const baseMaxCx = Math.floor(box.right * this.invCellSize);
    const baseMinCy = Math.floor(box.top * this.invCellSize);
    const baseMaxCy = Math.floor(box.bottom * this.invCellSize);

    const maxRing = Math.max(
      0,
      baseMinCx - this.gridMinCx,
      this.gridMaxCx - baseMaxCx,
      baseMinCy - this.gridMinCy,
      this.gridMaxCy - baseMaxCy
    );

    const queryStamp = this.nextStamp();
    let bestOverlap = Infinity;
    let minDistSq = Infinity;
    let bestDx = 0;
    let bestDy = 0;

    const visitedStamp = this.visitedStamp;
    const cells = this.cells;
    const gMinCx = this.gridMinCx;
    const gMaxCx = this.gridMaxCx;
    const gMinCy = this.gridMinCy;
    const gMaxCy = this.gridMaxCy;

    // Ring 0: all cells intersecting `box`
    const r0MinCx = Math.max(baseMinCx, gMinCx);
    const r0MaxCx = Math.min(baseMaxCx, gMaxCx);
    const r0MinCy = Math.max(baseMinCy, gMinCy);
    const r0MaxCy = Math.min(baseMaxCy, gMaxCy);
    for (let cy = r0MinCy; cy <= r0MaxCy; cy += 1) {
      for (let cx = r0MinCx; cx <= r0MaxCx; cx += 1) {
        const bucket = cells.get(cellKey(cx, cy));
        if (!bucket) {
          continue;
        }
        for (let i = 0; i < bucket.length; i += 1) {
          const r = bucket[i] as SpatialRectEntry;
          if (visitedStamp[r.id] === queryStamp) {
            continue;
          }
          visitedStamp[r.id] = queryStamp;
          if (ignorePersonId && r.personId === ignorePersonId) {
            continue;
          }
          const dx = Math.max(0, r.left - box.right, box.left - r.right);
          const dy = Math.max(0, r.top - box.bottom, box.top - r.bottom);
          if (dx === 0 && dy === 0) {
            const ovX = Math.min(box.right, r.right) - Math.max(box.left, r.left);
            const ovY = Math.min(box.bottom, r.bottom) - Math.max(box.top, r.top);
            const overlapSep = -Math.min(ovX, ovY);
            if (overlapSep < bestOverlap) {
              bestOverlap = overlapSep;
            }
          } else if (bestOverlap > 0) {
            const dSq = dx * dx + dy * dy;
            if (dSq < minDistSq) {
              minDistSq = dSq;
              bestDx = dx;
              bestDy = dy;
            }
          }
        }
      }
    }

    if (bestOverlap <= 0) {
      return bestOverlap;
    }

    // Expanding rings around `box` (any rect not seen in ring 0 cannot overlap `box`)
    for (let ring = 1; ring <= maxRing; ring += 1) {
      const minPossibleDist = (ring - 1) * this.cellSize;
      if (minDistSq <= minPossibleDist * minPossibleDist) {
        break;
      }

      const rMinCx = baseMinCx - ring;
      const rMaxCx = baseMaxCx + ring;
      const rMinCy = baseMinCy - ring;
      const rMaxCy = baseMaxCy + ring;

      const cMinCx = Math.max(rMinCx, gMinCx);
      const cMaxCx = Math.min(rMaxCx, gMaxCx);
      if (rMinCy >= gMinCy && rMinCy <= gMaxCy) {
        for (let cx = cMinCx; cx <= cMaxCx; cx += 1) {
          const bucket = cells.get(cellKey(cx, rMinCy));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i += 1) {
            const r = bucket[i] as SpatialRectEntry;
            if (visitedStamp[r.id] === queryStamp) continue;
            visitedStamp[r.id] = queryStamp;
            if (ignorePersonId && r.personId === ignorePersonId) continue;
            const dx = Math.max(0, r.left - box.right, box.left - r.right);
            const dy = Math.max(0, r.top - box.bottom, box.top - r.bottom);
            const dSq = dx * dx + dy * dy;
            if (dSq < minDistSq) {
              minDistSq = dSq;
              bestDx = dx;
              bestDy = dy;
            }
          }
        }
      }
      if (rMaxCy >= gMinCy && rMaxCy <= gMaxCy) {
        for (let cx = cMinCx; cx <= cMaxCx; cx += 1) {
          const bucket = cells.get(cellKey(cx, rMaxCy));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i += 1) {
            const r = bucket[i] as SpatialRectEntry;
            if (visitedStamp[r.id] === queryStamp) continue;
            visitedStamp[r.id] = queryStamp;
            if (ignorePersonId && r.personId === ignorePersonId) continue;
            const dx = Math.max(0, r.left - box.right, box.left - r.right);
            const dy = Math.max(0, r.top - box.bottom, box.top - r.bottom);
            const dSq = dx * dx + dy * dy;
            if (dSq < minDistSq) {
              minDistSq = dSq;
              bestDx = dx;
              bestDy = dy;
            }
          }
        }
      }
      const cMinCy = Math.max(rMinCy + 1, gMinCy);
      const cMaxCy = Math.min(rMaxCy - 1, gMaxCy);
      if (rMinCx >= gMinCx && rMinCx <= gMaxCx) {
        for (let cy = cMinCy; cy <= cMaxCy; cy += 1) {
          const bucket = cells.get(cellKey(rMinCx, cy));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i += 1) {
            const r = bucket[i] as SpatialRectEntry;
            if (visitedStamp[r.id] === queryStamp) continue;
            visitedStamp[r.id] = queryStamp;
            if (ignorePersonId && r.personId === ignorePersonId) continue;
            const dx = Math.max(0, r.left - box.right, box.left - r.right);
            const dy = Math.max(0, r.top - box.bottom, box.top - r.bottom);
            const dSq = dx * dx + dy * dy;
            if (dSq < minDistSq) {
              minDistSq = dSq;
              bestDx = dx;
              bestDy = dy;
            }
          }
        }
      }
      if (rMaxCx >= gMinCx && rMaxCx <= gMaxCx) {
        for (let cy = cMinCy; cy <= cMaxCy; cy += 1) {
          const bucket = cells.get(cellKey(rMaxCx, cy));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i += 1) {
            const r = bucket[i] as SpatialRectEntry;
            if (visitedStamp[r.id] === queryStamp) continue;
            visitedStamp[r.id] = queryStamp;
            if (ignorePersonId && r.personId === ignorePersonId) continue;
            const dx = Math.max(0, r.left - box.right, box.left - r.right);
            const dy = Math.max(0, r.top - box.bottom, box.top - r.bottom);
            const dSq = dx * dx + dy * dy;
            if (dSq < minDistSq) {
              minDistSq = dSq;
              bestDx = dx;
              bestDy = dy;
            }
          }
        }
      }
    }

    return minDistSq === Infinity ? Infinity : Math.hypot(bestDx, bestDy);
  }
}
