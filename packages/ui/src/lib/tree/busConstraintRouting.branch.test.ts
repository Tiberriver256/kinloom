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
});
