import { describe, expect, it } from 'vitest';
import { SpatialRectGrid } from './spatialRectGrid.js';
import { type RectBox, rectsOverlap } from './svgHelpers.js';

interface TaggedRect extends RectBox {
  readonly personId?: string;
}

function bruteForceMinSeparation(
  box: RectBox,
  occupied: readonly TaggedRect[],
  ignorePersonId?: string
): number {
  let minSep = Infinity;
  for (const r of occupied) {
    if (ignorePersonId && r.personId === ignorePersonId) {
      continue;
    }
    const dx = Math.max(0, r.left - box.right, box.left - r.right);
    const dy = Math.max(0, r.top - box.bottom, box.top - r.bottom);
    if (dx === 0 && dy === 0) {
      const ovX = Math.min(box.right, r.right) - Math.max(box.left, r.left);
      const ovY = Math.min(box.bottom, r.bottom) - Math.max(box.top, r.top);
      minSep = Math.min(minSep, -Math.min(ovX, ovY));
    } else {
      minSep = Math.min(minSep, Math.hypot(dx, dy));
    }
  }
  return minSep;
}

function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('SpatialRectGrid', () => {
  it('handles empty grid and all-ignored entries cleanly', () => {
    const grid = new SpatialRectGrid(64);
    const probe: RectBox = { left: 10, right: 50, top: 10, bottom: 30 };

    expect(grid.size).toBe(0);
    expect(grid.hasOverlap(probe, 2)).toBe(false);
    expect(grid.minSeparation(probe)).toBe(Infinity);

    grid.insert({ left: 15, right: 45, top: 12, bottom: 28 }, 'p_self');
    expect(grid.size).toBe(1);
    expect(grid.hasOverlap(probe, 2, 'p_self')).toBe(false);
    expect(grid.minSeparation(probe, 'p_self')).toBe(Infinity);
    expect(grid.hasOverlap(probe, 2, 'p_other')).toBe(true);
    expect(grid.minSeparation(probe, 'p_other')).toBeLessThan(0);

    // Query completely outside grid bounds
    expect(grid.hasOverlap({ left: 500, right: 550, top: 500, bottom: 520 }, 4)).toBe(false);
  });

  it('matches brute-force rectsOverlap and minRectSeparation across overlapping, adjacent, and distant boxes', () => {
    const rand = createPrng(1337);
    const grid = new SpatialRectGrid(64);
    const rects: TaggedRect[] = [];

    for (let i = 0; i < 120; i += 1) {
      const left = -150 + rand() * 900;
      const top = -100 + rand() * 700;
      const w = 20 + rand() * 160;
      const h = 14 + rand() * 50;
      const personId = i % 5 === 0 ? `p_${i % 10}` : undefined;
      const rect: TaggedRect = personId
        ? { left, right: left + w, top, bottom: top + h, personId }
        : { left, right: left + w, top, bottom: top + h };
      rects.push(rect);
      grid.insert(rect, personId);
    }

    for (let q = 0; q < 200; q += 1) {
      const left = -250 + rand() * 1100;
      const top = -200 + rand() * 900;
      const w = 15 + rand() * 150;
      const h = 12 + rand() * 45;
      const box: RectBox = { left, right: left + w, top, bottom: top + h };
      const pad = q % 3 === 0 ? 0 : q % 3 === 1 ? 2.5 : 6;
      const ignorePersonId = q % 4 === 0 ? `p_${q % 10}` : undefined;

      const expectedOverlap = rects.some((r) => {
        if (ignorePersonId && r.personId === ignorePersonId) return false;
        return rectsOverlap(box, r, pad);
      });
      expect(grid.hasOverlap(box, pad, ignorePersonId)).toBe(expectedOverlap);

      const expectedSep = bruteForceMinSeparation(box, rects, ignorePersonId);
      const actualSep = grid.minSeparation(box, ignorePersonId);
      expect(actualSep).toBeCloseTo(expectedSep, 10);
    }
  });

  it('finds exact separation across multiple expanding rings in all four directions', () => {
    const grid = new SpatialRectGrid(32);
    const center: RectBox = { left: 200, right: 220, top: 200, bottom: 220 };
    const directions: readonly RectBox[] = [
      { left: 200, right: 220, top: 40, bottom: 60 }, // far north
      { left: 200, right: 220, top: 360, bottom: 380 }, // far south
      { left: 40, right: 60, top: 200, bottom: 220 }, // far west
      { left: 360, right: 380, top: 200, bottom: 220 }, // far east
    ];

    for (const dir of directions) {
      const dirGrid = new SpatialRectGrid(32);
      dirGrid.insert(dir);
      expect(dirGrid.minSeparation(center)).toBeCloseTo(140, 10);
    }

    for (const dir of directions) {
      grid.insert(dir);
    }
    expect(grid.minSeparation(center)).toBeCloseTo(140, 10);
  });

  it('grows storage past 256 entries, expands dense grid bounds, falls back to sparse map, and honors abortAtOrBelow', () => {
    // 1) Grow storage (> 256 entries) and expand dense grid in all 4 directions
    const growing = new SpatialRectGrid(16);
    for (let i = 0; i < 270; i += 1) {
      const x = (i - 135) * 4;
      const y = ((i % 20) - 10) * 4;
      growing.insertCoords(x, x + 6, y, y + 6, `p_${i % 15}`);
    }
    expect(growing.size).toBe(270);
    // Dense grid resize in negative & positive X/Y
    growing.insertCoords(-2000, -1980, -2000, -1980, 'p_neg');
    growing.insertCoords(2000, 2020, 2000, 2020, 'p_pos');
    expect(growing.hasOverlapCoords(-1995, -1985, -1995, -1985, 0)).toBe(true);
    expect(growing.hasOverlapCoords(-1995, -1985, -1995, -1985, 0, 'p_neg')).toBe(false);

    // 2) Early abort in ring 0 (overlap and positive separation) and expanding rings (all 4 sides)
    const abortGrid = new SpatialRectGrid(32);
    abortGrid.insertCoords(100, 140, 100, 140, 'p_overlap');
    expect(abortGrid.minSeparationCoords(110, 130, 110, 130, undefined, -5)).toBe(-20);
    expect(abortGrid.minSeparationCoords(145, 160, 100, 140, undefined, 10)).toBe(5);

    const ringAbortGrid = new SpatialRectGrid(32);
    ringAbortGrid.insertCoords(100, 120, 10, 30, 'p_north');
    ringAbortGrid.insertCoords(100, 120, 200, 220, 'p_south');
    ringAbortGrid.insertCoords(10, 30, 100, 120, 'p_west');
    ringAbortGrid.insertCoords(200, 220, 100, 120, 'p_east');
    expect(ringAbortGrid.minSeparationCoords(100, 120, 100, 120, 'p_north', 90)).toBe(80);
    expect(ringAbortGrid.minSeparationCoords(100, 120, 100, 120, 'p_south', 90)).toBe(70);
    expect(ringAbortGrid.minSeparationCoords(100, 120, 100, 120, undefined, 200)).toBe(70);

    // Single-side ring aborts for south, west, and east
    const southOnly = new SpatialRectGrid(32);
    southOnly.insertCoords(100, 120, 200, 220);
    expect(southOnly.minSeparationCoords(100, 120, 100, 120, undefined, 100)).toBe(80);

    const westOnly = new SpatialRectGrid(32);
    westOnly.insertCoords(10, 30, 100, 120);
    expect(westOnly.minSeparationCoords(100, 120, 100, 120, undefined, 100)).toBe(70);

    const eastOnly = new SpatialRectGrid(32);
    eastOnly.insertCoords(200, 220, 100, 120);
    expect(eastOnly.minSeparationCoords(100, 120, 100, 120, undefined, 100)).toBe(80);

    // 3) Sparse fallback on initial insert (cols*rows > 65536) AND on dense-to-sparse migration
    const sparseInit = new SpatialRectGrid(1);
    sparseInit.insertCoords(0, 400, 0, 400, 'p_huge');
    expect(sparseInit.hasOverlapCoords(10, 20, 10, 20, 0)).toBe(true);
    expect(sparseInit.hasOverlapCoords(10, 20, 10, 20, 0, 'p_huge')).toBe(false);
    expect(sparseInit.hasOverlapCoords(500, 510, 500, 510, 0)).toBe(false);

    const denseToSparse = new SpatialRectGrid(16);
    denseToSparse.insertCoords(0, 30, 0, 30, 'p_origin');
    // Force dense->sparse migration (> 65536 cells)
    denseToSparse.insertCoords(8000, 8030, 8000, 8030, 'p_far');
    // Also place multi-cell boxes in sparse mode around (1000, 1000) for ring-0 & ring-N queries
    denseToSparse.insertCoords(1000, 1040, 1000, 1040, 'p_s1');
    denseToSparse.insertCoords(1000, 1020, 900, 920, 'p_snorth');
    denseToSparse.insertCoords(1000, 1020, 1100, 1120, 'p_ssouth');
    denseToSparse.insertCoords(900, 920, 1000, 1020, 'p_swest');
    denseToSparse.insertCoords(1100, 1120, 1000, 1020, 'p_seast');

    expect(denseToSparse.hasOverlapCoords(1005, 1035, 1005, 1035, 0)).toBe(true);
    expect(denseToSparse.hasOverlapCoords(1005, 1035, 1005, 1035, 0, 'p_s1')).toBe(false);
    expect(denseToSparse.hasOverlapCoords(1050, 1060, 1050, 1060, 0)).toBe(false);
    expect(denseToSparse.minSeparationCoords(1005, 1025, 1005, 1025, 'p_s1')).toBeCloseTo(75, 10);
    expect(denseToSparse.minSeparationCoords(5, 15, 5, 15, 'p_origin')).toBeCloseTo(Math.hypot(885, 985), 6);
  });
});
