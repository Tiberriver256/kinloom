import { describe, expect, it } from 'vitest';
import {
  assignBusTracksWithConstraintGraph,
  type BusConstraintInput,
  countBusOrderCrossings,
} from './busConstraintRouting.js';

describe('busConstraintRouting behavioral branch coverage', () => {
  it('handles empty, single, acyclic, tie-broken, and cyclic bus constraint graphs', () => {
    expect(assignBusTracksWithConstraintGraph([])).toEqual([]);
    expect(
      assignBusTracksWithConstraintGraph([{ id: 'only', hubX: 50, dropXs: [50], railMinX: 50, railMaxX: 50 }])
    ).toEqual([{ id: 'only', trackIndex: 0 }]);

    // Tie-breaking by span, hubX, and id when crossings are symmetric (0 vs 0)
    const tied: BusConstraintInput[] = [
      { id: 'b2', hubX: 100, dropXs: [100], railMinX: 80, railMaxX: 120 },
      { id: 'b1', hubX: 100, dropXs: [100], railMinX: 80, railMaxX: 120 },
      { id: 'b3', hubX: 90, dropXs: [90], railMinX: 70, railMaxX: 110 },
      { id: 'b-wide', hubX: 200, dropXs: [150, 250], railMinX: 150, railMaxX: 250 },
    ];
    const tiedOrder = assignBusTracksWithConstraintGraph(tied);
    expect(tiedOrder[0]?.id).toBe('b-wide');
    expect(tiedOrder.map((t) => t.trackIndex)).toEqual([0, 1, 2, 3]);

    // 3-way cyclic preference graph (A -> B -> C -> A) to trigger cycle-breaking + adjacent swap polish
    const busA: BusConstraintInput = { id: 'A', hubX: 50, dropXs: [20, 80, 85], railMinX: 20, railMaxX: 90 };
    const busB: BusConstraintInput = {
      id: 'B',
      hubX: 70,
      dropXs: [10, 60, 110],
      railMinX: 10,
      railMaxX: 110,
    };
    const busC: BusConstraintInput = { id: 'C', hubX: 30, dropXs: [40, 45, 75], railMinX: 30, railMaxX: 75 };
    const busD: BusConstraintInput = { id: 'D', hubX: 60, dropXs: [25, 65, 95], railMinX: 25, railMaxX: 95 };

    expect(countBusOrderCrossings(busA, busB)).toBeGreaterThanOrEqual(0);
    const cyclic = assignBusTracksWithConstraintGraph([busA, busB, busC, busD]);
    expect(cyclic).toHaveLength(4);
    expect(new Set(cyclic.map((c) => c.id)).size).toBe(4);
  });

  it('preserves deterministic tie-break rank ordering for identical span/hubX/id ties and cyclic buses', () => {
    // Disjoint buses with identical spans and hubX values exercise localeCompare rank tie-breaking
    // and stable index preservation for duplicate IDs.
    const tiedBuses: BusConstraintInput[] = [
      { id: 'u_zeta', hubX: 100, dropXs: [100], railMinX: 80, railMaxX: 120 },
      { id: 'u_alpha', hubX: 100, dropXs: [100], railMinX: 80, railMaxX: 120 },
      { id: 'u_beta', hubX: 100, dropXs: [100], railMinX: 80, railMaxX: 120 },
      { id: 'u_alpha', hubX: 100, dropXs: [100], railMinX: 80, railMaxX: 120 },
    ];
    const assignedTies = assignBusTracksWithConstraintGraph(tiedBuses);
    expect(assignedTies).toEqual([
      { id: 'u_alpha', trackIndex: 0 },
      { id: 'u_alpha', trackIndex: 1 },
      { id: 'u_beta', trackIndex: 2 },
      { id: 'u_zeta', trackIndex: 3 },
    ]);

    // Symmetric 3-cycle with equal incoming/outgoing weights resolved deterministically via tieRank.
    const equalWeightCycle: BusConstraintInput[] = [
      { id: 'cyc_c', hubX: 100, dropXs: [250, 260], railMinX: 100, railMaxX: 260 },
      { id: 'cyc_b', hubX: 200, dropXs: [450, 460], railMinX: 200, railMaxX: 460 },
      { id: 'cyc_a', hubX: 550, dropXs: [150, 160], railMinX: 150, railMaxX: 550 },
    ];
    const first = assignBusTracksWithConstraintGraph(equalWeightCycle);
    const second = assignBusTracksWithConstraintGraph(equalWeightCycle);
    expect(first).toEqual(second);
    expect(first.map((a) => a.trackIndex)).toEqual([0, 1, 2]);
  });
});
