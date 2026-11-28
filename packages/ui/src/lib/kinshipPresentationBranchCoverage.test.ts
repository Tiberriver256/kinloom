import type { KinshipPathResult, KinshipStep } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  computeLifespanOverlapSparkline,
  formatKinshipPresentation,
  partitionKinshipTopology,
} from './kinshipPresentation.js';

function makeResult(overrides: Record<string, unknown> = {}): KinshipPathResult {
  return {
    connected: true,
    relationshipLabel: 'first cousin',
    steps: [] as never,
    pathPersonIds: [],
    commonAncestorIds: [],
    sharedPlaces: [],
    overlapYears: null,
    ...overrides,
  } as unknown as KinshipPathResult;
}

describe('kinshipPresentation behavioral branch coverage', () => {
  it('formats same-person, unconnected, connected_of, and connected_phrase summaries', () => {
    const same = formatKinshipPresentation({
      fromId: 'p1',
      toId: 'p1',
      personAName: 'Alice',
      personBName: 'Alice',
      result: makeResult(),
    });
    expect(same.kind).toBe('same_person');
    expect(same.hopsValue).toBe('0 steps');

    const unconnected = formatKinshipPresentation({
      fromId: 'p1',
      toId: 'p2',
      personAName: 'Alice',
      personBName: 'Bob',
      result: makeResult({ connected: false }),
    });
    expect(unconnected.kind).toBe('unconnected');

    const connectedOf = formatKinshipPresentation({
      fromId: 'p1',
      toId: 'p2',
      personAName: 'Alice',
      personBName: 'Bob',
      result: makeResult({
        relationshipLabel: 'mother of',
        steps: [{ fromPersonId: 'p1', toPersonId: 'p2', relation: 'parent' }] as never,
      }),
    });
    expect(connectedOf.kind).toBe('connected_of');
    expect(connectedOf.hopsValue).toBe('1 step');

    const connectedPhrase = formatKinshipPresentation({
      fromId: 'p1',
      toId: 'p2',
      personAName: 'Alice',
      personBName: 'Bob',
      result: makeResult({
        relationshipLabel: 'first cousins',
        steps: [
          { fromPersonId: 'p1', toPersonId: 'p3', relation: 'child' },
          { fromPersonId: 'p3', toPersonId: 'p2', relation: 'parent' },
        ] as never,
      }),
    });
    expect(connectedPhrase.kind).toBe('connected_phrase');
    expect(connectedPhrase.hopsValue).toBe('2 steps');
  });

  it('partitions V-topology and linear-topology fallback chains accurately', () => {
    // Short path (< 3 people) -> linear
    const short = partitionKinshipTopology(
      ['p1', 'p2'] as never,
      [{ fromPersonId: 'p1', toPersonId: 'p2', relation: 'child' }] as unknown as KinshipStep[]
    );
    expect(short.topology).toBe('linear');
    expect(short.orderedNodes.map((n) => n.role)).toEqual(['endpoint', 'endpoint']);

    // Starts with parent -> cannot be V
    const startsParent = partitionKinshipTopology(['p1', 'p2', 'p3'], [
      { fromPersonId: 'p1', toPersonId: 'p2', relation: 'parent' },
      { fromPersonId: 'p2', toPersonId: 'p3', relation: 'parent' },
    ] as unknown as KinshipStep[]);
    expect(startsParent.topology).toBe('linear');
    expect(startsParent.orderedNodes[1]?.role).toBe('linear');

    // Child after parent (zig-zag) -> linear
    const zigZag = partitionKinshipTopology(['p1', 'p2', 'p3', 'p4'], [
      { fromPersonId: 'p1', toPersonId: 'p2', relation: 'child' },
      { fromPersonId: 'p2', toPersonId: 'p3', relation: 'parent' },
      { fromPersonId: 'p3', toPersonId: 'p4', relation: 'child' },
    ] as unknown as KinshipStep[]);
    expect(zigZag.topology).toBe('linear');

    // Non-parent/child relation (spouse) -> linear
    const spouseChain = partitionKinshipTopology(['p1', 'p2', 'p3'], [
      { fromPersonId: 'p1', toPersonId: 'p2', relation: 'child' },
      { fromPersonId: 'p2', toPersonId: 'p3', relation: 'spouse' as KinshipStep['relation'] },
    ] as unknown as KinshipStep[]);
    expect(spouseChain.topology).toBe('linear');

    // Valid V-topology with ascending, apex, and descending nodes
    const validV = partitionKinshipTopology(['p1', 'p2', 'p3', 'p4', 'p5'], [
      { fromPersonId: 'p1', toPersonId: 'p2', relation: 'child' },
      { fromPersonId: 'p2', toPersonId: 'p3', relation: 'child' },
      { fromPersonId: 'p3', toPersonId: 'p4', relation: 'parent' },
      { fromPersonId: 'p4', toPersonId: 'p5', relation: 'parent' },
    ] as unknown as KinshipStep[]);
    expect(validV.topology).toBe('v');
    if (validV.topology === 'v') {
      expect(validV.apex.personId).toBe('p3');
      expect(validV.orderedNodes.map((n) => n.role)).toEqual([
        'endpoint',
        'ascending',
        'apex',
        'descending',
        'endpoint',
      ]);
    }
  });

  it('computes lifespan overlap sparklines for missing births, living defaults, deceased defaults, and overlaps', () => {
    expect(
      computeLifespanOverlapSparkline(
        { birth_year: null, death_year: null, is_living: false },
        { birth_year: 1900, death_year: 1970, is_living: false },
        null
      )
    ).toBeNull();

    const livingAndDeceased = computeLifespanOverlapSparkline(
      { birth_year: 1980, death_year: null, is_living: true },
      { birth_year: 1920, death_year: null, is_living: false },
      { start: 1980, end: 1992, durationYears: 12 },
      2026
    );
    expect(livingAndDeceased?.personA.endYear).toBe(2026);
    expect(livingAndDeceased?.personB.endYear).toBe(1992);
    expect(livingAndDeceased?.overlap?.durationYears).toBe(12);

    const noOverlap = computeLifespanOverlapSparkline(
      { birth_year: 1800, death_year: 1850, is_living: false },
      { birth_year: 1900, death_year: 1950, is_living: false },
      null
    );
    expect(noOverlap?.overlap).toBeNull();
  });
});
