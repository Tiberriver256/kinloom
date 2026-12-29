import type { RectBox } from './svgHelpers.js';

export interface SpatialRectEntry extends RectBox {
  readonly id: number;
  readonly personId?: string | undefined;
}

const CELL_KEY_OFFSET = 32768;
const CELL_KEY_STRIDE = 65536;
const MAX_DENSE_CELLS = 65536;
const INITIAL_CAPACITY = 256;

function cellKey(cx: number, cy: number): number {
  return (cx + CELL_KEY_OFFSET) * CELL_KEY_STRIDE + (cy + CELL_KEY_OFFSET);
}

/**
 * Uniform 2D spatial hash grid for fast rectangle overlap and minimum-separation queries.
 * Stores rectangle coordinates in contiguous Float64Arrays and uses a direct-indexed 2D cell
 * array (falling back to a sparse Map only for extreme coordinate spans) with monotonic query
 * stamps to deduplicate multi-cell rectangles with zero per-query heap allocations.
 */
export class SpatialRectGrid {
  readonly cellSize: number;
  private readonly invCellSize: number;

  private capacity = INITIAL_CAPACITY;
  private lefts = new Float64Array(INITIAL_CAPACITY);
  private rights = new Float64Array(INITIAL_CAPACITY);
  private tops = new Float64Array(INITIAL_CAPACITY);
  private bottoms = new Float64Array(INITIAL_CAPACITY);
  private personKeys = new Int32Array(INITIAL_CAPACITY);
  private visitedStamp = new Int32Array(INITIAL_CAPACITY);

  private readonly personIdToKey = new Map<string, number>();
  private nextPersonKey = 1;

  private useDense = true;
  private denseOriginCx = 0;
  private denseOriginCy = 0;
  private denseCols = 0;
  private denseRows = 0;
  private denseCells: (number[] | undefined)[] = [];
  private sparseCells: Map<number, number[]> | null = null;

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

  private growStorage(): void {
    const nextCap = this.capacity * 2;
    const nextLefts = new Float64Array(nextCap);
    const nextRights = new Float64Array(nextCap);
    const nextTops = new Float64Array(nextCap);
    const nextBottoms = new Float64Array(nextCap);
    const nextPersonKeys = new Int32Array(nextCap);
    const nextVisited = new Int32Array(nextCap);

    nextLefts.set(this.lefts);
    nextRights.set(this.rights);
    nextTops.set(this.tops);
    nextBottoms.set(this.bottoms);
    nextPersonKeys.set(this.personKeys);
    nextVisited.set(this.visitedStamp);

    this.lefts = nextLefts;
    this.rights = nextRights;
    this.tops = nextTops;
    this.bottoms = nextBottoms;
    this.personKeys = nextPersonKeys;
    this.visitedStamp = nextVisited;
    this.capacity = nextCap;
  }

  private ensureDenseBounds(minCx: number, maxCx: number, minCy: number, maxCy: number): void {
    if (this.denseCols === 0) {
      const originCx = minCx - 8;
      const originCy = minCy - 8;
      const cols = Math.max(80, maxCx - originCx + 16);
      const rows = Math.max(64, maxCy - originCy + 16);
      if (cols * rows > MAX_DENSE_CELLS) {
        this.useDense = false;
        this.sparseCells = new Map();
        return;
      }
      this.denseOriginCx = originCx;
      this.denseOriginCy = originCy;
      this.denseCols = cols;
      this.denseRows = rows;
      this.denseCells = new Array<number[] | undefined>(cols * rows);
      return;
    }

    const curMaxCx = this.denseOriginCx + this.denseCols - 1;
    const curMaxCy = this.denseOriginCy + this.denseRows - 1;
    if (
      minCx >= this.denseOriginCx &&
      maxCx <= curMaxCx &&
      minCy >= this.denseOriginCy &&
      maxCy <= curMaxCy
    ) {
      return;
    }

    const newOriginCx = minCx < this.denseOriginCx ? minCx - 16 : this.denseOriginCx;
    const newOriginCy = minCy < this.denseOriginCy ? minCy - 16 : this.denseOriginCy;
    const newMaxCx = maxCx > curMaxCx ? maxCx + 16 : curMaxCx;
    const newMaxCy = maxCy > curMaxCy ? maxCy + 16 : curMaxCy;
    const newCols = newMaxCx - newOriginCx + 1;
    const newRows = newMaxCy - newOriginCy + 1;

    if (newCols * newRows > MAX_DENSE_CELLS) {
      const sparse = new Map<number, number[]>();
      const oldCells = this.denseCells;
      const oldOriginCx = this.denseOriginCx;
      const oldOriginCy = this.denseOriginCy;
      const oldCols = this.denseCols;
      const oldRows = this.denseRows;
      for (let ry = 0; ry < oldRows; ry += 1) {
        const rowOff = ry * oldCols;
        const cy = oldOriginCy + ry;
        for (let rx = 0; rx < oldCols; rx += 1) {
          const bucket = oldCells[rowOff + rx];
          if (bucket) {
            sparse.set(cellKey(oldOriginCx + rx, cy), bucket);
          }
        }
      }
      this.useDense = false;
      this.denseCells = [];
      this.denseCols = 0;
      this.denseRows = 0;
      this.sparseCells = sparse;
      return;
    }

    const nextCells = new Array<number[] | undefined>(newCols * newRows);
    const oldCells = this.denseCells;
    const oldCols = this.denseCols;
    const oldRows = this.denseRows;
    const dx = this.denseOriginCx - newOriginCx;
    const dy = this.denseOriginCy - newOriginCy;
    for (let ry = 0; ry < oldRows; ry += 1) {
      const oldRowOff = ry * oldCols;
      const newRowOff = (ry + dy) * newCols + dx;
      for (let rx = 0; rx < oldCols; rx += 1) {
        const bucket = oldCells[oldRowOff + rx];
        if (bucket !== undefined) {
          nextCells[newRowOff + rx] = bucket;
        }
      }
    }
    this.denseOriginCx = newOriginCx;
    this.denseOriginCy = newOriginCy;
    this.denseCols = newCols;
    this.denseRows = newRows;
    this.denseCells = nextCells;
  }

  insert(rect: RectBox, personId?: string): void {
    this.insertCoords(rect.left, rect.right, rect.top, rect.bottom, personId);
  }

  insertCoords(left: number, right: number, top: number, bottom: number, personId?: string): void {
    const id = this.entryCount;
    if (id >= this.capacity) {
      this.growStorage();
    }
    this.entryCount = id + 1;

    this.lefts[id] = left;
    this.rights[id] = right;
    this.tops[id] = top;
    this.bottoms[id] = bottom;
    this.visitedStamp[id] = 0;

    if (personId) {
      let key = this.personIdToKey.get(personId);
      if (key === undefined) {
        key = this.nextPersonKey;
        this.nextPersonKey += 1;
        this.personIdToKey.set(personId, key);
      }
      this.personKeys[id] = key;
    } else {
      this.personKeys[id] = 0;
    }

    const inv = this.invCellSize;
    const minCx = Math.floor(left * inv);
    const maxCx = Math.floor(right * inv);
    const minCy = Math.floor(top * inv);
    const maxCy = Math.floor(bottom * inv);

    if (minCx < this.gridMinCx) this.gridMinCx = minCx;
    if (maxCx > this.gridMaxCx) this.gridMaxCx = maxCx;
    if (minCy < this.gridMinCy) this.gridMinCy = minCy;
    if (maxCy > this.gridMaxCy) this.gridMaxCy = maxCy;

    if (this.useDense) {
      this.ensureDenseBounds(minCx, maxCx, minCy, maxCy);
    }

    if (this.useDense) {
      const cells = this.denseCells;
      const originCx = this.denseOriginCx;
      const originCy = this.denseOriginCy;
      const cols = this.denseCols;
      for (let cy = minCy; cy <= maxCy; cy += 1) {
        const rowOff = (cy - originCy) * cols - originCx;
        for (let cx = minCx; cx <= maxCx; cx += 1) {
          const idx = rowOff + cx;
          let bucket = cells[idx];
          if (bucket === undefined) {
            bucket = [id];
            cells[idx] = bucket;
          } else {
            bucket.push(id);
          }
        }
      }
    } else {
      const sparse = this.sparseCells as Map<number, number[]>;
      for (let cy = minCy; cy <= maxCy; cy += 1) {
        for (let cx = minCx; cx <= maxCx; cx += 1) {
          const key = cellKey(cx, cy);
          let bucket = sparse.get(key);
          if (bucket === undefined) {
            bucket = [id];
            sparse.set(key, bucket);
          } else {
            bucket.push(id);
          }
        }
      }
    }
  }

  private nextStamp(): number {
    this.stamp += 1;
    if (this.stamp >= 0x7fffffff) {
      this.visitedStamp.fill(0, 0, this.entryCount);
      this.stamp = 1;
    }
    return this.stamp;
  }

  hasOverlap(box: RectBox, pad: number, ignorePersonId?: string): boolean {
    return this.hasOverlapCoords(box.left, box.right, box.top, box.bottom, pad, ignorePersonId);
  }

  hasOverlapCoords(
    left: number,
    right: number,
    top: number,
    bottom: number,
    pad: number,
    ignorePersonId?: string
  ): boolean {
    if (this.entryCount === 0) {
      return false;
    }

    const qLeft = left - pad;
    const qRight = right + pad;
    const qTop = top - pad;
    const qBottom = bottom + pad;

    const inv = this.invCellSize;
    const minCx = Math.floor(qLeft * inv);
    const maxCx = Math.floor(qRight * inv);
    const minCy = Math.floor(qTop * inv);
    const maxCy = Math.floor(qBottom * inv);

    const gMinCx = this.gridMinCx;
    const gMaxCx = this.gridMaxCx;
    const gMinCy = this.gridMinCy;
    const gMaxCy = this.gridMaxCy;

    if (maxCx < gMinCx || minCx > gMaxCx || maxCy < gMinCy || minCy > gMaxCy) {
      return false;
    }

    const queryStamp = this.nextStamp();
    const clampedMinCx = Math.max(minCx, gMinCx);
    const clampedMaxCx = Math.min(maxCx, gMaxCx);
    const clampedMinCy = Math.max(minCy, gMinCy);
    const clampedMaxCy = Math.min(maxCy, gMaxCy);

    const ignoreKey = ignorePersonId ? (this.personIdToKey.get(ignorePersonId) ?? -1) : -1;
    const lefts = this.lefts;
    const rights = this.rights;
    const tops = this.tops;
    const bottoms = this.bottoms;
    const personKeys = this.personKeys;
    const visitedStamp = this.visitedStamp;

    if (this.useDense) {
      const cells = this.denseCells;
      const originCx = this.denseOriginCx;
      const originCy = this.denseOriginCy;
      const cols = this.denseCols;
      for (let cy = clampedMinCy; cy <= clampedMaxCy; cy += 1) {
        const rowOff = (cy - originCy) * cols - originCx;
        for (let cx = clampedMinCx; cx <= clampedMaxCx; cx += 1) {
          const bucket = cells[rowOff + cx];
          if (bucket === undefined) {
            continue;
          }
          for (let i = 0, len = bucket.length; i < len; i += 1) {
            const id = bucket[i] as number;
            if (visitedStamp[id] === queryStamp) {
              continue;
            }
            visitedStamp[id] = queryStamp;
            if (ignoreKey > 0 && personKeys[id] === ignoreKey) {
              continue;
            }
            if (
              !(
                qRight < (lefts[id] as number) ||
                qLeft > (rights[id] as number) ||
                qBottom < (tops[id] as number) ||
                qTop > (bottoms[id] as number)
              )
            ) {
              return true;
            }
          }
        }
      }
      return false;
    }

    const sparse = this.sparseCells as Map<number, number[]>;
    for (let cy = clampedMinCy; cy <= clampedMaxCy; cy += 1) {
      for (let cx = clampedMinCx; cx <= clampedMaxCx; cx += 1) {
        const bucket = sparse.get(cellKey(cx, cy));
        if (bucket === undefined) {
          continue;
        }
        for (let i = 0, len = bucket.length; i < len; i += 1) {
          const id = bucket[i] as number;
          if (visitedStamp[id] === queryStamp) {
            continue;
          }
          visitedStamp[id] = queryStamp;
          if (ignoreKey > 0 && personKeys[id] === ignoreKey) {
            continue;
          }
          if (
            !(
              qRight < (lefts[id] as number) ||
              qLeft > (rights[id] as number) ||
              qBottom < (tops[id] as number) ||
              qTop > (bottoms[id] as number)
            )
          ) {
            return true;
          }
        }
      }
    }

    return false;
  }

  minSeparation(box: RectBox, ignorePersonId?: string): number {
    return this.minSeparationCoords(box.left, box.right, box.top, box.bottom, ignorePersonId);
  }

  minSeparationCoords(
    left: number,
    right: number,
    top: number,
    bottom: number,
    ignorePersonId?: string,
    abortAtOrBelow = -Infinity
  ): number {
    if (this.entryCount === 0) {
      return Infinity;
    }

    const inv = this.invCellSize;
    const baseMinCx = Math.floor(left * inv);
    const baseMaxCx = Math.floor(right * inv);
    const baseMinCy = Math.floor(top * inv);
    const baseMaxCy = Math.floor(bottom * inv);

    const gMinCx = this.gridMinCx;
    const gMaxCx = this.gridMaxCx;
    const gMinCy = this.gridMinCy;
    const gMaxCy = this.gridMaxCy;

    let maxRing = 0;
    const dLeft = baseMinCx - gMinCx;
    if (dLeft > maxRing) maxRing = dLeft;
    const dRight = gMaxCx - baseMaxCx;
    if (dRight > maxRing) maxRing = dRight;
    const dTop = baseMinCy - gMinCy;
    if (dTop > maxRing) maxRing = dTop;
    const dBottom = gMaxCy - baseMaxCy;
    if (dBottom > maxRing) maxRing = dBottom;

    const queryStamp = this.nextStamp();
    let bestOverlap = Infinity;
    let minDistSq = Infinity;
    let bestDx = 0;
    let bestDy = 0;

    const hasAbort = abortAtOrBelow > -Infinity;
    const abortVal = abortAtOrBelow;
    const abortPosSq = abortVal > 0 ? abortVal * abortVal : -1;

    const ignoreKey = ignorePersonId ? (this.personIdToKey.get(ignorePersonId) ?? -1) : -1;
    const lefts = this.lefts;
    const rights = this.rights;
    const tops = this.tops;
    const bottoms = this.bottoms;
    const personKeys = this.personKeys;
    const visitedStamp = this.visitedStamp;
    const useDense = this.useDense;
    const denseCells = this.denseCells;
    const originCx = this.denseOriginCx;
    const originCy = this.denseOriginCy;
    const cols = this.denseCols;
    const sparse = this.sparseCells;

    // Ring 0: all cells intersecting the query box
    const r0MinCx = Math.max(baseMinCx, gMinCx);
    const r0MaxCx = Math.min(baseMaxCx, gMaxCx);
    const r0MinCy = Math.max(baseMinCy, gMinCy);
    const r0MaxCy = Math.min(baseMaxCy, gMaxCy);

    for (let cy = r0MinCy; cy <= r0MaxCy; cy += 1) {
      const rowOff = useDense ? (cy - originCy) * cols - originCx : 0;
      for (let cx = r0MinCx; cx <= r0MaxCx; cx += 1) {
        const bucket = useDense
          ? denseCells[rowOff + cx]
          : (sparse as Map<number, number[]>).get(cellKey(cx, cy));
        if (bucket === undefined) {
          continue;
        }
        for (let i = 0, len = bucket.length; i < len; i += 1) {
          const id = bucket[i] as number;
          if (visitedStamp[id] === queryStamp) {
            continue;
          }
          visitedStamp[id] = queryStamp;
          if (ignoreKey > 0 && personKeys[id] === ignoreKey) {
            continue;
          }
          const rLeft = lefts[id] as number;
          const rRight = rights[id] as number;
          const rTop = tops[id] as number;
          const rBottom = bottoms[id] as number;
          const dx1 = rLeft - right;
          const dx2 = left - rRight;
          const dx = dx1 > 0 ? dx1 : Math.max(dx2, 0);
          const dy1 = rTop - bottom;
          const dy2 = top - rBottom;
          const dy = dy1 > 0 ? dy1 : Math.max(dy2, 0);
          if (dx === 0 && dy === 0) {
            const ovX = Math.min(right, rRight) - Math.max(left, rLeft);
            const ovY = Math.min(bottom, rBottom) - Math.max(top, rTop);
            const overlapSep = -Math.min(ovX, ovY);
            if (overlapSep < bestOverlap) {
              bestOverlap = overlapSep;
              if (hasAbort && bestOverlap <= abortVal) {
                return bestOverlap;
              }
            }
          } else if (bestOverlap > 0) {
            const dSq = dx * dx + dy * dy;
            if (dSq < minDistSq) {
              minDistSq = dSq;
              bestDx = dx;
              bestDy = dy;
              if (abortPosSq >= 0 && minDistSq <= abortPosSq) {
                return Math.hypot(bestDx, bestDy);
              }
            }
          }
        }
      }
    }

    if (bestOverlap <= 0) {
      return bestOverlap;
    }

    // Expanding rings around the query box (any rect not seen in ring 0 cannot overlap the box)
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
        const rowOff = useDense ? (rMinCy - originCy) * cols - originCx : 0;
        for (let cx = cMinCx; cx <= cMaxCx; cx += 1) {
          const bucket = useDense
            ? denseCells[rowOff + cx]
            : (sparse as Map<number, number[]>).get(cellKey(cx, rMinCy));
          if (bucket === undefined) continue;
          for (let i = 0, len = bucket.length; i < len; i += 1) {
            const id = bucket[i] as number;
            if (visitedStamp[id] === queryStamp) continue;
            visitedStamp[id] = queryStamp;
            if (ignoreKey > 0 && personKeys[id] === ignoreKey) continue;
            const dx1 = (lefts[id] as number) - right;
            const dx2 = left - (rights[id] as number);
            const dx = dx1 > 0 ? dx1 : Math.max(dx2, 0);
            const dy1 = (tops[id] as number) - bottom;
            const dy2 = top - (bottoms[id] as number);
            const dy = dy1 > 0 ? dy1 : Math.max(dy2, 0);
            const dSq = dx * dx + dy * dy;
            if (dSq < minDistSq) {
              minDistSq = dSq;
              bestDx = dx;
              bestDy = dy;
              if (abortPosSq >= 0 && minDistSq <= abortPosSq) {
                return Math.hypot(bestDx, bestDy);
              }
            }
          }
        }
      }
      if (rMaxCy >= gMinCy && rMaxCy <= gMaxCy) {
        const rowOff = useDense ? (rMaxCy - originCy) * cols - originCx : 0;
        for (let cx = cMinCx; cx <= cMaxCx; cx += 1) {
          const bucket = useDense
            ? denseCells[rowOff + cx]
            : (sparse as Map<number, number[]>).get(cellKey(cx, rMaxCy));
          if (bucket === undefined) continue;
          for (let i = 0, len = bucket.length; i < len; i += 1) {
            const id = bucket[i] as number;
            if (visitedStamp[id] === queryStamp) continue;
            visitedStamp[id] = queryStamp;
            if (ignoreKey > 0 && personKeys[id] === ignoreKey) continue;
            const dx1 = (lefts[id] as number) - right;
            const dx2 = left - (rights[id] as number);
            const dx = dx1 > 0 ? dx1 : Math.max(dx2, 0);
            const dy1 = (tops[id] as number) - bottom;
            const dy2 = top - (bottoms[id] as number);
            const dy = dy1 > 0 ? dy1 : Math.max(dy2, 0);
            const dSq = dx * dx + dy * dy;
            if (dSq < minDistSq) {
              minDistSq = dSq;
              bestDx = dx;
              bestDy = dy;
              if (abortPosSq >= 0 && minDistSq <= abortPosSq) {
                return Math.hypot(bestDx, bestDy);
              }
            }
          }
        }
      }
      const cMinCy = Math.max(rMinCy + 1, gMinCy);
      const cMaxCy = Math.min(rMaxCy - 1, gMaxCy);
      if (rMinCx >= gMinCx && rMinCx <= gMaxCx) {
        for (let cy = cMinCy; cy <= cMaxCy; cy += 1) {
          const bucket = useDense
            ? denseCells[(cy - originCy) * cols + (rMinCx - originCx)]
            : (sparse as Map<number, number[]>).get(cellKey(rMinCx, cy));
          if (bucket === undefined) continue;
          for (let i = 0, len = bucket.length; i < len; i += 1) {
            const id = bucket[i] as number;
            if (visitedStamp[id] === queryStamp) continue;
            visitedStamp[id] = queryStamp;
            if (ignoreKey > 0 && personKeys[id] === ignoreKey) continue;
            const dx1 = (lefts[id] as number) - right;
            const dx2 = left - (rights[id] as number);
            const dx = dx1 > 0 ? dx1 : Math.max(dx2, 0);
            const dy1 = (tops[id] as number) - bottom;
            const dy2 = top - (bottoms[id] as number);
            const dy = dy1 > 0 ? dy1 : Math.max(dy2, 0);
            const dSq = dx * dx + dy * dy;
            if (dSq < minDistSq) {
              minDistSq = dSq;
              bestDx = dx;
              bestDy = dy;
              if (abortPosSq >= 0 && minDistSq <= abortPosSq) {
                return Math.hypot(bestDx, bestDy);
              }
            }
          }
        }
      }
      if (rMaxCx >= gMinCx && rMaxCx <= gMaxCx) {
        for (let cy = cMinCy; cy <= cMaxCy; cy += 1) {
          const bucket = useDense
            ? denseCells[(cy - originCy) * cols + (rMaxCx - originCx)]
            : (sparse as Map<number, number[]>).get(cellKey(rMaxCx, cy));
          if (bucket === undefined) continue;
          for (let i = 0, len = bucket.length; i < len; i += 1) {
            const id = bucket[i] as number;
            if (visitedStamp[id] === queryStamp) continue;
            visitedStamp[id] = queryStamp;
            if (ignoreKey > 0 && personKeys[id] === ignoreKey) continue;
            const dx1 = (lefts[id] as number) - right;
            const dx2 = left - (rights[id] as number);
            const dx = dx1 > 0 ? dx1 : Math.max(dx2, 0);
            const dy1 = (tops[id] as number) - bottom;
            const dy2 = top - (bottoms[id] as number);
            const dy = dy1 > 0 ? dy1 : Math.max(dy2, 0);
            const dSq = dx * dx + dy * dy;
            if (dSq < minDistSq) {
              minDistSq = dSq;
              bestDx = dx;
              bestDy = dy;
              if (abortPosSq >= 0 && minDistSq <= abortPosSq) {
                return Math.hypot(bestDx, bestDy);
              }
            }
          }
        }
      }
    }

    return minDistSq === Infinity ? Infinity : Math.hypot(bestDx, bestDy);
  }
}
