import type { Person } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  computeKinshipLoomLabelPlacements,
  computeKinshipLoomLayout,
  computeKinshipLoomSpotlight,
  type KinshipLoomNode,
} from './kinshipLoomModel.js';
import type { ArchivalTreeModel } from './types.js';

function makePerson(id: string, fullName: string, overrides: Partial<Person> = {}): Person {
  return {
    id,
    slug: id,
    full_name: fullName,
    surname: overrides.surname ?? 'Stout',
    branch: overrides.branch ?? 'Main',
    birth_year: overrides.birth_year ?? null,
    death_year: overrides.death_year ?? null,
    is_living: false,
    ...overrides,
  } as unknown as Person;
}

function makeModel(
  people: readonly Person[],
  unions: ArchivalTreeModel['unions'] = [],
  anchorPersonId: string | null = null
): ArchivalTreeModel {
  const genByPersonId = new Map<string, number>();
  for (let idx = 0; idx < people.length; idx += 1) {
    const p = people[idx];
    if (p) genByPersonId.set(p.id, idx % 3);
  }
  return {
    visiblePeople: people,
    generations: [[], [], []],
    genByPersonId,
    unions,
    anchorPersonId,
    peopleById: new Map(people.map((p) => [p.id, p])),
    parentIdsByPerson: new Map(),
    childIdsByPerson: new Map(),
  } as unknown as ArchivalTreeModel;
}

describe('kinshipLoomModel behavioral branch coverage', () => {
  it('handles empty models and single-year / multi-century models with estimated years and branch fallbacks', () => {
    const empty = computeKinshipLoomLayout({ model: makeModel([]) });
    expect(empty.nodes).toEqual([]);
    expect(empty.decadeTicks).toEqual([]);

    const p1 = makePerson('p1', 'Alice', { birth_year: 1850, branch: '  ', surname: 'Alpha' });
    const p2 = makePerson('p2', 'Bob', { birth_year: 1850, branch: '', surname: '' });
    const p3 = makePerson('p3', 'Carol', { birth_year: null, branch: 'Main' });

    const singleYearLayout = computeKinshipLoomLayout({
      model: makeModel(
        [p1, p2, p3],
        [
          {
            id: 'u1',
            partnerIds: ['p1', 'p2'],
            allChildIds: ['p3', 'missing-child'],
          } as unknown as ArchivalTreeModel['unions'][number],
          {
            id: 'u1-dup',
            partnerIds: ['p1', 'p2'],
            allChildIds: ['p3'],
          } as unknown as ArchivalTreeModel['unions'][number],
        ],
        'p1'
      ),
    });

    expect(singleYearLayout.nodes).toHaveLength(3);
    expect(singleYearLayout.nodes.find((n) => n.person.id === 'p1')?.isAnchor).toBe(true);
    expect(singleYearLayout.nodes.find((n) => n.person.id === 'p2')?.branchKey).toBe('Archive');
    expect(singleYearLayout.nodes.find((n) => n.person.id === 'p3')?.isEstimatedYear).toBe(true);
    expect(singleYearLayout.threads.some((t) => t.kind === 'union' && t.isCrossBranch)).toBe(true);
    expect(singleYearLayout.threads.filter((t) => t.kind === 'lineage')).toHaveLength(2);

    const span300 = computeKinshipLoomLayout({
      model: makeModel([
        makePerson('a', 'A', { birth_year: 1650 }),
        makePerson('b', 'B', { birth_year: 1960 }),
      ]),
    });
    expect(span300.decadeTicks.length).toBeGreaterThan(0);

    const span150 = computeKinshipLoomLayout({
      model: makeModel([
        makePerson('a', 'A', { birth_year: 1800 }),
        makePerson('b', 'B', { birth_year: 1950 }),
      ]),
    });
    expect(span150.decadeTicks.length).toBeGreaterThan(0);

    const span80 = computeKinshipLoomLayout({
      model: makeModel([
        makePerson('a', 'A', { birth_year: 1850 }),
        makePerson('b', 'B', { birth_year: 1930 }),
      ]),
    });
    expect(span80.decadeTicks.length).toBeGreaterThan(0);
  });

  it('computes collision-free label placements including priority ordering, right-edge flipping, and crowded fallback', () => {
    expect(
      computeKinshipLoomLabelPlacements({
        nodes: [],
        visiblePersonIds: new Set(),
        width: 800,
        height: 400,
      }).size
    ).toBe(0);

    const crowdedNodes: KinshipLoomNode[] = Array.from({ length: 35 }, (_, idx) => ({
      person: makePerson(`n${idx}`, `Archival Relative Number ${idx}`),
      x: 760,
      y: 120,
      effectiveYear: 1880,
      isEstimatedYear: false,
      branchKey: 'Main',
      generation: 0,
      isAnchor: idx === 0,
    }));

    const placements = computeKinshipLoomLabelPlacements({
      nodes: crowdedNodes,
      visiblePersonIds: new Set(crowdedNodes.map((n) => n.person.id)),
      width: 800,
      height: 220,
      priorityPersonId: 'n10',
    });

    expect(placements.size).toBe(35);
    expect(placements.get('n10')?.textAnchor).toBe('end');
    expect([...placements.values()].some((p) => p.hasLeader)).toBe(true);
  });

  it('returns null spotlight when focusPersonId is null or unknown', () => {
    const model = makeModel([makePerson('p1', 'Alice', { birth_year: 1900 })]);
    expect(computeKinshipLoomSpotlight(model, null)).toBeNull();
    expect(computeKinshipLoomSpotlight(model, 'nonexistent')).toBeNull();
  });
});
