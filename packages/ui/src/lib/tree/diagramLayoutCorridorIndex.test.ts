import type { KinshipEdge, Person } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  buildArchivalTreeModel,
  computeArchivalDiagramLayout,
  type DiagramPoint,
} from '../archivalTreeModel.js';
import {
  buildObstacleSpatialIndex,
  type CorridorSpanIndex,
  findBestClearCorridor,
  findVerticalBlockerBounds,
  getCorridorSpanIndex,
  hasAnyHorizontalBlocker,
  hasAnyVerticalBlocker,
  type ObstacleRect,
} from './diagramLayout.js';

const OBSTACLE_PAD_X = 4;
const OBSTACLE_PAD_Y = 1;

function bruteForceHorizontalCollision(
  x1: number,
  x2: number,
  y: number,
  obstacles: readonly ObstacleRect[],
  skipNodeId1: string | null,
  skipNodeId2: string | null
): boolean {
  const minX = Math.min(x1, x2);
  const maxX = Math.max(x1, x2);
  for (const rect of obstacles) {
    if (rect.kind === 'node' && (rect.ownerId === skipNodeId1 || rect.ownerId === skipNodeId2)) {
      continue;
    }
    if (
      y >= rect.top - OBSTACLE_PAD_Y &&
      y <= rect.bottom + OBSTACLE_PAD_Y &&
      maxX > rect.left - OBSTACLE_PAD_X &&
      minX < rect.right + OBSTACLE_PAD_X
    ) {
      return true;
    }
  }
  return false;
}

function bruteForceBestCorridor(
  corridors: Int32Array,
  preferredX: number,
  usedCorridorCounts: ReadonlyMap<number, number>,
  isClear: (x: number) => boolean
): number | null {
  const sorted = [...corridors].toSorted((a, b) => {
    const costA = Math.abs(a - preferredX) + (usedCorridorCounts.get(a) ?? 0) * 14;
    const costB = Math.abs(b - preferredX) + (usedCorridorCounts.get(b) ?? 0) * 14;
    if (costA !== costB) return costA - costB;
    return a - b;
  });
  for (const candX of sorted) {
    if (isClear(candX)) {
      return candX;
    }
  }
  return null;
}

function makeSyntheticPerson(
  id: string,
  fullName: string,
  birthYear: number,
  deathYear: number | null,
  lineageGroup: Person['lineage_group'] = 'collateral'
): Person {
  const parts = fullName.split(' ');
  return {
    id,
    slug: id.replaceAll('_', '-'),
    full_name: fullName,
    given_name: parts[0] ?? fullName,
    surname: parts.at(-1) ?? '',
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: lineageGroup,
    branch: 'alder_line',
    birth_edtf: String(birthYear),
    death_edtf: deathYear !== null ? String(deathYear) : '',
    birth_year: birthYear,
    death_year: deathYear,
    portrait_url: null,
    event_count: 1,
    primary_place_id: 'plc_synth',
  };
}

function buildDenseCrossGenArchive(targetPeople: number): {
  readonly people: Person[];
  readonly kinship: KinshipEdge[];
} {
  const people: Person[] = [];
  const kinship: KinshipEdge[] = [];
  let seq = 0;
  const add = (
    name: string,
    by: number,
    dy: number | null,
    lg: Person['lineage_group'] = 'collateral'
  ): string => {
    seq += 1;
    const id = `p_${seq}`;
    people.push(makeSyntheticPerson(id, name, by, dy, lg));
    return id;
  };
  const marry = (a: string, b: string): void => {
    kinship.push({ from: a, to: b, relation: 'spouse' }, { from: b, to: a, relation: 'spouse' });
  };
  const parent = (c: string, p1: string, p2?: string): void => {
    kinship.push({ from: p1, to: c, relation: 'parent' });
    if (p2) kinship.push({ from: p2, to: c, relation: 'parent' });
  };

  const gens: [string, string][][] = [];
  const numFounders = Math.max(4, Math.floor(targetPeople / 75));
  const g0: [string, string][] = [];
  for (let i = 0; i < numFounders; i += 1) {
    const a = add(`FounderA${i} Alder`, 1750 + i, 1820 + i, i === 0 ? 'pivot_ancestor' : 'ancestor');
    const b = add(`FounderB${i} Mercer`, 1752 + i, 1822 + i, 'ancestor');
    marry(a, b);
    g0.push([a, b]);
  }
  gens.push(g0);

  for (let g = 1; g < 6 && people.length < targetPeople; g += 1) {
    const prev = gens[g - 1] ?? [];
    const cur: [string, string][] = [];
    const baseYear = 1750 + g * 28;
    for (let uIdx = 0; uIdx < prev.length && people.length < targetPeople; uIdx += 1) {
      const couple = prev[uIdx];
      if (!couple) continue;
      const [pa, pb] = couple;
      if (uIdx % 2 === 0 && people.length < targetPeople) {
        parent(add(`Infant${g}_${uIdx} Alder`, baseYear, baseYear + 1), pa, pb);
      }
      const count = g <= 2 ? 3 : 2;
      for (let c = 0; c < count && people.length < targetPeople; c += 1) {
        const isDirect = uIdx === 0 && c === 0;
        const cid = add(
          `Person${g}_${uIdx}_${c} Alder`,
          baseYear + c * 2,
          baseYear + 70 + c * 2,
          isDirect ? 'descendant' : 'collateral'
        );
        parent(cid, pa, pb);
        if (g < 5 && c < 2 && people.length < targetPeople) {
          const sp = add(
            `Spouse${g}_${uIdx}_${c} Birch`,
            baseYear + c * 2 + 1,
            baseYear + 71 + c * 2,
            isDirect ? 'descendant_spouse' : 'collateral'
          );
          marry(cid, sp);
          cur.push([cid, sp]);
          if (g >= 2) {
            const prev2 = gens[g - 2];
            const gp = prev2 ? prev2[(uIdx * 5 + c) % prev2.length] : undefined;
            if (gp) {
              parent(sp, gp[0], gp[1]);
            }
          }
        }
      }
    }
    gens.push(cur);
  }
  return { people, kinship };
}

function polylineIntersectsRect(
  points: readonly DiagramPoint[],
  rect: { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number }
): boolean {
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (!a || !b) continue;
    if (a.x === b.x) {
      const minY = Math.min(a.y, b.y);
      const maxY = Math.max(a.y, b.y);
      if (a.x > rect.left && a.x < rect.right && maxY > rect.top && minY < rect.bottom) {
        return true;
      }
    } else if (a.y === b.y) {
      const minX = Math.min(a.x, b.x);
      const maxX = Math.max(a.x, b.x);
      if (a.y > rect.top && a.y < rect.bottom && maxX > rect.left && minX < rect.right) {
        return true;
      }
    }
  }
  return false;
}

describe('ObstacleSpatialIndex horizontal & corridor precomputation', () => {
  it('matches brute-force horizontal collision semantics across padding boundaries, stripe edges, and owner skips', () => {
    const obstacles: ObstacleRect[] = [
      { idx: 0, left: 200, right: 320, top: 100, bottom: 160, ownerId: 'node_a', kind: 'node' },
      { idx: 1, left: 400, right: 560, top: 120, bottom: 260, ownerId: 'node_b', kind: 'node' },
      { idx: 2, left: 260, right: 440, top: 128, bottom: 190, ownerId: 'strip_1', kind: 'early_strip' },
      { idx: 3, left: 600, right: 740, top: 256, bottom: 310, ownerId: 'toggle_1', kind: 'sibling_toggle' },
    ];
    const index = buildObstacleSpatialIndex(obstacles, 400);

    const testYs = [98, 99, 100, 127, 128, 160, 161, 162, 255, 256, 311, 312, 390];
    const testXs: [number, number][] = [
      [100, 196], // exactly touching left - OBSTACLE_PAD_X (strict < / > => no hit)
      [100, 197], // 1px inside left - OBSTACLE_PAD_X => hit
      [324, 396], // exactly touching right + PAD_X and next left - PAD_X => no hit
      [323, 396], // 1px inside right + PAD_X => hit
      [500, 210], // reversed x1 > x2
      [250, 250], // zero-length segment inside rect
      [800, 900], // strictly past rightmost obstacle
    ];
    const skipPairs: [string | null, string | null][] = [
      [null, null],
      ['node_a', null],
      ['node_a', 'node_b'],
      ['strip_1', 'toggle_1'], // non-node kinds must never be skipped
    ];

    for (const y of testYs) {
      for (const [x1, x2] of testXs) {
        for (const [skip1, skip2] of skipPairs) {
          expect(hasAnyHorizontalBlocker(index, x1, x2, y, skip1, skip2)).toBe(
            bruteForceHorizontalCollision(x1, x2, y, obstacles, skip1, skip2)
          );
        }
      }
    }
  });

  it('computes exact vertical blocker bounds and respects node owner skipping', () => {
    const obstacles: ObstacleRect[] = [
      { idx: 0, left: 200, right: 320, top: 100, bottom: 160, ownerId: 'parent_1', kind: 'node' },
      { idx: 1, left: 220, right: 340, top: 180, bottom: 240, ownerId: 'strip_1', kind: 'early_strip' },
      { idx: 2, left: 210, right: 360, top: 260, bottom: 320, ownerId: 'toggle_1', kind: 'sibling_toggle' },
    ];
    const index = buildObstacleSpatialIndex(obstacles, 400);

    expect(findVerticalBlockerBounds(index, 250, 50, 350, 'parent_1', null)).toEqual({
      top: 180,
      bottom: 320,
      left: 210,
      right: 360,
    });
    expect(findVerticalBlockerBounds(index, 250, 50, 170, 'parent_1', null)).toBeNull();
    expect(findVerticalBlockerBounds(index, 900, 50, 350, null, null)).toBeNull();
    expect(hasAnyVerticalBlocker(index, 250, 50, 170, 'parent_1', null)).toBe(false);
    expect(hasAnyVerticalBlocker(index, 250, 50, 350, 'parent_1', null)).toBe(true);
  });

  it('caches precomputed sorted corridor spans once per stripe span and matches brute-force outward selection with O(1) probes', () => {
    const obstacles: ObstacleRect[] = [];
    for (let i = 0; i < 400; i += 1) {
      const left = 160 + i * 180;
      obstacles.push({
        idx: i,
        left,
        right: left + 140,
        top: 100 + (i % 2) * 140,
        bottom: 180 + (i % 2) * 140,
        ownerId: `n_${i}`,
        kind: 'node',
      });
    }
    const maxContentX = 160 + 400 * 180;
    const index = buildObstacleSpatialIndex(obstacles, 400);
    const cache = new Map<number, CorridorSpanIndex>();

    // Single-stripe span cache hit check
    const span1 = getCorridorSpanIndex(index, 110, 120, maxContentX, cache);
    const span1Again = getCorridorSpanIndex(index, 115, 125, maxContentX, cache);
    expect(span1Again).toBe(span1);
    expect(span1.corridors.length).toBeGreaterThan(200);
    for (let i = 1; i < span1.corridors.length; i += 1) {
      expect(Number(span1.corridors[i])).toBeGreaterThan(Number(span1.corridors[i - 1]));
      expect(Number(span1.corridors[i])).toBeGreaterThanOrEqual(136);
    }

    // Multi-stripe span cache hit check
    const multiSpan = getCorridorSpanIndex(index, 110, 300, maxContentX, cache);
    const multiSpanAgain = getCorridorSpanIndex(index, 115, 295, maxContentX, cache);
    expect(multiSpanAgain).toBe(multiSpan);

    // Low maxContentX must still clamp outer-right slots to MIN_SAFE_CORRIDOR_X (136)
    const narrowSpan = getCorridorSpanIndex(buildObstacleSpatialIndex([], 400), 50, 120, 40, new Map());
    expect(narrowSpan.corridors.length).toBeGreaterThan(0);
    for (let i = 0; i < narrowSpan.corridors.length; i += 1) {
      expect(Number(narrowSpan.corridors[i])).toBeGreaterThanOrEqual(136);
    }

    // Branch-and-bound regression guard: finding a nearby clear corridor across 1,000+ candidates
    // must evaluate only O(1) candidates rather than linearly scanning all O(M) corridors.
    const usedCounts = new Map<number, number>();
    const preferredX = 160 + 200 * 180 + 70;
    let probes = 0;
    const chosen = findBestClearCorridor(multiSpan.corridors, preferredX, usedCounts, (candX) => {
      probes += 1;
      return !hasAnyVerticalBlocker(index, candX, 110, 300, null, null);
    });
    expect(chosen).not.toBeNull();
    expect(probes).toBeLessThanOrEqual(8);

    // Exact parity with brute-force sorting under usage penalties and distance ties
    const smallCorridors = new Int32Array([136, 150, 164, 180, 200]);
    const tieUsed = new Map<number, number>([[150, 1]]);
    const blockedSet = new Set<number>([180]);
    for (const pref of [120, 150, 157, 164, 190, 250]) {
      const actual = findBestClearCorridor(smallCorridors, pref, tieUsed, (x) => !blockedSet.has(x));
      const expected = bruteForceBestCorridor(smallCorridors, pref, tieUsed, (x) => !blockedSet.has(x));
      expect(actual).toBe(expected);
    }

    // Empty corridor array returns null cleanly
    expect(findBestClearCorridor(new Int32Array(0), 200, usedCounts, () => true)).toBeNull();
  });

  it('routes dense 600-person cross-generation archive with zero obstacle collisions and deterministic output', () => {
    const { people, kinship } = buildDenseCrossGenArchive(600);
    const baseModel = buildArchivalTreeModel({ people, kinship, mode: 'full' });
    const expanded = new Set(baseModel.unions.map((u) => u.id));
    const model = buildArchivalTreeModel({ people, kinship, mode: 'full', expandedUnionIds: expanded });

    const layout1 = computeArchivalDiagramLayout(model);
    const layout2 = computeArchivalDiagramLayout(model);
    expect(layout1.buses).toEqual(layout2.buses);

    const nodeRects = layout1.nodes.map((n) => ({
      id: n.person.id,
      left: n.x,
      right: n.x + n.width,
      top: n.y,
      bottom: n.y + n.height,
    }));

    let detourCount = 0;
    let collisions = 0;
    for (const bus of layout1.buses) {
      for (const drop of bus.childDrops) {
        if (drop.points.length > 2) {
          detourCount += 1;
        }
        for (const rect of nodeRects) {
          if (rect.id !== drop.childId && polylineIntersectsRect(drop.points, rect)) {
            collisions += 1;
          }
        }
      }
    }

    expect(detourCount).toBeGreaterThan(50);
    expect(collisions).toBe(0);
  });
});
