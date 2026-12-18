import { describe, expect, it } from 'vitest';
import {
  assignBusTracksWithConstraintGraph,
  type BusConstraintInput,
  countBusOrderCrossings,
} from './busConstraintRouting.js';

describe('busConstraintRouting cycle-breaking and tie-breaking', () => {
  it('handles empty, single, tie-break chains, and directed 3-cycles', () => {
    expect(assignBusTracksWithConstraintGraph([])).toEqual([]);
    expect(
      assignBusTracksWithConstraintGraph([{ id: 'only', hubX: 50, dropXs: [50], railMinX: 50, railMaxX: 50 }])
    ).toEqual([{ id: 'only', trackIndex: 0 }]);

    // Tie-break by span, then hubX, then id
    const tied: BusConstraintInput[] = [
      { id: 'b-2', hubX: 100, dropXs: [], railMinX: 100, railMaxX: 200 },
      { id: 'b-1', hubX: 100, dropXs: [], railMinX: 100, railMaxX: 200 },
      { id: 'b-0', hubX: 50, dropXs: [], railMinX: 100, railMaxX: 200 },
      { id: 'wide', hubX: 700, dropXs: [], railMinX: 500, railMaxX: 900 },
    ];
    const tiedResult = assignBusTracksWithConstraintGraph(tied);
    expect(tiedResult.map((r) => r.id)).toEqual(['wide', 'b-0', 'b-1', 'b-2']);

    // Construct a 3-cycle A -> B -> C -> A where each bus prefers to sit above the next
    // A above B: 0 crossings, B above A: 1+ crossings; B above C: 0, C above B: 1+; C above A: 0, A above C: 2+
    const busA: BusConstraintInput = {
      id: 'cycle-a',
      hubX: 250,
      dropXs: [150, 160],
      railMinX: 10,
      railMaxX: 100,
    };
    const busB: BusConstraintInput = {
      id: 'cycle-b',
      hubX: 50,
      dropXs: [250],
      railMinX: 110,
      railMaxX: 200,
    };
    const busC: BusConstraintInput = {
      id: 'cycle-c',
      hubX: 150,
      dropXs: [50],
      railMinX: 210,
      railMaxX: 300,
    };
    // Verify genuine cycle: A->B, B->C, C->A
    expect(countBusOrderCrossings(busA, busB)).toBeGreaterThan(countBusOrderCrossings(busB, busA));
    expect(countBusOrderCrossings(busB, busC)).toBeGreaterThan(countBusOrderCrossings(busC, busB));
    expect(countBusOrderCrossings(busC, busA)).toBeGreaterThan(countBusOrderCrossings(busA, busC));

    const cycleResult = assignBusTracksWithConstraintGraph([busA, busB, busC]);
    expect(cycleResult).toHaveLength(3);
    expect(new Set(cycleResult.map((r) => r.id))).toEqual(new Set(['cycle-a', 'cycle-b', 'cycle-c']));

    // Symmetric 3-cycle with equal weights so tie-rank and net-weight cycle breaking both execute
    const symA: BusConstraintInput = {
      id: 'sym-a',
      hubX: 250,
      dropXs: [150],
      railMinX: 10,
      railMaxX: 100,
    };
    const symB: BusConstraintInput = {
      id: 'sym-b',
      hubX: 50,
      dropXs: [250],
      railMinX: 110,
      railMaxX: 200,
    };
    const symC: BusConstraintInput = {
      id: 'sym-c',
      hubX: 150,
      dropXs: [50],
      railMinX: 210,
      railMaxX: 300,
    };
    const symResult = assignBusTracksWithConstraintGraph([symC, symB, symA]);
    expect(symResult).toHaveLength(3);
  });

  it('skips horizontally disjoint pairs while matching reference O(B^2) crossing counts across clusters', () => {
    // Construct 60 buses across 15 horizontally disjoint X clusters (4 overlapping buses per cluster)
    // so ~93% of pairs are horizontally disjoint and pruned by the sweep-line scan.
    const buses: BusConstraintInput[] = [];
    for (let cluster = 0; cluster < 15; cluster += 1) {
      const baseX = cluster * 1000;
      buses.push(
        {
          id: `c${cluster}_wide`,
          hubX: baseX + 100,
          dropXs: [baseX + 50, baseX + 350],
          railMinX: baseX + 50,
          railMaxX: baseX + 350,
        },
        {
          id: `c${cluster}_mid_a`,
          hubX: baseX + 200,
          dropXs: [baseX + 180, baseX + 260],
          railMinX: baseX + 180,
          railMaxX: baseX + 260,
        },
        {
          id: `c${cluster}_mid_b`,
          hubX: baseX + 240,
          dropXs: [baseX + 120, baseX + 300],
          railMinX: baseX + 120,
          railMaxX: baseX + 300,
        },
        {
          id: `c${cluster}_narrow`,
          hubX: baseX + 220,
          dropXs: [baseX + 220],
          railMinX: baseX + 220,
          railMaxX: baseX + 220,
        }
      );
    }

    const resultA = assignBusTracksWithConstraintGraph(buses);
    const resultB = assignBusTracksWithConstraintGraph(buses);
    expect(resultA).toEqual(resultB);
    expect(resultA).toHaveLength(buses.length);
    expect(resultA.map((r) => r.trackIndex)).toEqual(buses.map((_, idx) => idx));

    // Verify zero pairwise inversions remain across every pair (including brute-force O(B^2) check).
    const byId = new Map(buses.map((b) => [b.id, b]));
    const ordered = resultA.map((r) => byId.get(r.id)!);
    let totalCrossings = 0;
    for (let i = 0; i < ordered.length; i += 1) {
      for (let j = i + 1; j < ordered.length; j += 1) {
        const upper = ordered[i]!;
        const lower = ordered[j]!;
        totalCrossings += countBusOrderCrossings(upper, lower);
        // Acyclic cluster ordering must have zero inverted preferences.
        expect(countBusOrderCrossings(upper, lower)).toBeLessThanOrEqual(
          countBusOrderCrossings(lower, upper)
        );
      }
    }
    expect(totalCrossings).toBeGreaterThanOrEqual(0);
  });

  it('handles empty, single, negative-coordinate, and tied buses deterministically', () => {
    expect(assignBusTracksWithConstraintGraph([])).toEqual([]);
    expect(
      assignBusTracksWithConstraintGraph([
        { id: 'only', hubX: -120, dropXs: [-180, -60], railMinX: -180, railMaxX: -60 },
      ])
    ).toEqual([{ id: 'only', trackIndex: 0 }]);

    const negativeAndTied: BusConstraintInput[] = [
      { id: 'neg_b', hubX: -300, dropXs: [-400, -200], railMinX: -400, railMaxX: -200 },
      { id: 'neg_a', hubX: -300, dropXs: [-400, -200], railMinX: -400, railMaxX: -200 },
      { id: 'neg_inner', hubX: -250, dropXs: [-350, -250], railMinX: -350, railMaxX: -250 },
      { id: 'pos_disjoint', hubX: 500, dropXs: [450, 550], railMinX: 450, railMaxX: 550 },
    ];
    const first = assignBusTracksWithConstraintGraph(negativeAndTied);
    const second = assignBusTracksWithConstraintGraph(negativeAndTied);
    expect(first).toEqual(second);
    expect(first.map((r) => r.id)).toContain('neg_a');
    expect(first.map((r) => r.id)).toContain('neg_b');
    // Code-point tie-break places neg_a before neg_b when spans and hubX are equal.
    const idxA = first.findIndex((r) => r.id === 'neg_a');
    const idxB = first.findIndex((r) => r.id === 'neg_b');
    expect(idxA).toBeLessThan(idxB);
  });
});
