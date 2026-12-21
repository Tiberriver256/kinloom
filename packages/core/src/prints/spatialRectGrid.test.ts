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
});
