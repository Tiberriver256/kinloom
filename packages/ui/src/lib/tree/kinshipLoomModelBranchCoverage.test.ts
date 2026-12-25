import type { Person } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  computeKinshipLoomLabelPlacements,
  computeKinshipLoomLayout,
  computeKinshipLoomSpotlight,
  type KinshipLoomNode,
  spatialCellKey,
} from './kinshipLoomModel.js';
import type { ArchivalTreeModel } from './types.js';

function makePerson(id: string, fullName: string, overrides: Partial<Person> = {}): Person {
  return {
    id,
    slug: id,
    full_name: fullName,
    surname: overrides.surname ?? 'Alder',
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

  it('matches brute-force linear overlap placement across crowded layouts, cell boundaries, negative coordinates, and extreme coordinates', () => {
    interface BruteBox {
      readonly x0: number;
      readonly y0: number;
      readonly x1: number;
      readonly y1: number;
    }

    const bruteOverlap = (a: BruteBox, b: BruteBox): boolean =>
      a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

    const brutePlace = (
      nodes: readonly KinshipLoomNode[],
      visiblePersonIds: ReadonlySet<string>,
      width: number,
      height: number,
      priorityPersonId: string | null = null
    ) => {
      const visible = nodes
        .filter((n) => visiblePersonIds.has(n.person.id))
        .toSorted((a, b) => {
          if (a.person.id === priorityPersonId) return -1;
          if (b.person.id === priorityPersonId) return 1;
          return a.y - b.y || a.x - b.x || a.person.full_name.localeCompare(b.person.full_name);
        });
      const placed: BruteBox[] = [];
      const minCenterY = 14;
      const maxCenterY = Math.max(minCenterY, height - 12);
      const maxRightX = Math.max(68 + 60, width - 12);
      const dyOffsets: number[] = [0];
      for (let step = 1; step <= 14; step += 1) {
        dyOffsets.push(-step * 17, step * 17);
      }
      const out = new Map();
      for (const node of visible) {
        const labelW = Math.round(Math.max(44, Math.min(200, node.person.full_name.length * 6.6 + 12)));
        const preferLeft = node.x + 10 + labelW > maxRightX;
        const sides: readonly ('start' | 'end')[] = preferLeft ? ['end', 'start'] : ['start', 'end'];
        let chosen: { x: number; y: number; textAnchor: 'start' | 'end'; box: BruteBox } | null = null;
        outer: for (const dy of dyOffsets) {
          const candidateY = Math.round(Math.max(minCenterY, Math.min(maxCenterY, node.y + dy)) * 10) / 10;
          for (const side of sides) {
            const anchorX = side === 'start' ? node.x + 10 : node.x - 10;
            const boxX = side === 'start' ? anchorX - 3 : anchorX - labelW + 3;
            if (side === 'end' && boxX < 68) continue;
            if (side === 'start' && boxX + labelW > maxRightX) continue;
            const boxY = candidateY - 8;
            const box: BruteBox = { x0: boxX, y0: boxY, x1: boxX + labelW, y1: boxY + 16 };
            if (!placed.some((existing) => bruteOverlap(existing, box))) {
              chosen = { x: anchorX, y: candidateY, textAnchor: side, box };
              break outer;
            }
          }
        }
        if (!chosen) {
          const side: 'start' | 'end' = preferLeft && node.x - 10 - labelW >= 68 ? 'end' : 'start';
          const anchorX = side === 'start' ? node.x + 10 : node.x - 10;
          const boxX = side === 'start' ? anchorX - 3 : anchorX - labelW + 3;
          let fallbackY = Math.max(minCenterY, Math.min(maxCenterY, node.y));
          for (let attempt = 0; attempt < 24; attempt += 1) {
            const box: BruteBox = {
              x0: boxX,
              y0: fallbackY - 8,
              x1: boxX + labelW,
              y1: fallbackY + 8,
            };
            if (!placed.some((existing) => bruteOverlap(existing, box))) {
              chosen = { x: anchorX, y: fallbackY, textAnchor: side, box };
              break;
            }
            fallbackY = Math.min(maxCenterY, fallbackY + 17);
          }
          if (!chosen) {
            const boxY = fallbackY - 8;
            chosen = {
              x: anchorX,
              y: fallbackY,
              textAnchor: side,
              box: { x0: boxX, y0: boxY, x1: boxX + labelW, y1: boxY + 16 },
            };
          }
        }
        placed.push(chosen.box);
        out.set(node.person.id, {
          personId: node.person.id,
          x: chosen.x,
          y: chosen.y,
          textAnchor: chosen.textAnchor,
          width: labelW,
          height: 16,
          boxX: chosen.box.x0,
          boxY: chosen.box.y0,
          hasLeader: Math.abs(chosen.y - node.y) > 4,
        });
      }
      return out;
    };

    const scenarios: Array<{
      readonly nodes: KinshipLoomNode[];
      readonly width: number;
      readonly height: number;
      readonly priorityPersonId: string | null;
    }> = [
      // Crowded multi-column layout spanning cell boundaries (128x32)
      {
        nodes: Array.from({ length: 60 }, (_, idx) => ({
          person: makePerson(`c_${idx}`, `Relative ${String(idx).padStart(2, '0')} Branch`),
          x: 70 + (idx % 6) * 128 + (idx % 3) * 4,
          y: 24 + Math.floor(idx / 6) * 16 + (idx % 2) * 8,
          effectiveYear: 1850 + idx,
          isEstimatedYear: false,
          branchKey: 'Main',
          generation: idx % 4,
          isAnchor: idx === 0,
        })),
        width: 820,
        height: 260,
        priorityPersonId: 'c_17',
      },
      // Negative / out-of-bounds coordinates and tight compact viewport
      {
        nodes: Array.from({ length: 20 }, (_, idx) => ({
          person: makePerson(`neg_${idx}`, `Compact Relative ${idx}`),
          x: idx < 5 ? -40 + idx * 12 : 400 + (idx % 4) * 20,
          y: idx < 5 ? -20 + idx * 10 : 40 + idx * 5,
          effectiveYear: 1900,
          isEstimatedYear: false,
          branchKey: 'Main',
          generation: 0,
          isAnchor: false,
        })),
        width: 440,
        height: 180,
        priorityPersonId: 'neg_2',
      },
      // Extreme coordinates exercising non-Smi fallback cell key encoding
      {
        nodes: [
          {
            person: makePerson('far_1', 'Distant Relative One'),
            x: 3_000_000,
            y: 120,
            effectiveYear: 1880,
            isEstimatedYear: false,
            branchKey: 'Main',
            generation: 0,
            isAnchor: false,
          },
          {
            person: makePerson('far_2', 'Distant Relative Two'),
            x: 3_000_000,
            y: 120,
            effectiveYear: 1880,
            isEstimatedYear: false,
            branchKey: 'Main',
            generation: 0,
            isAnchor: false,
          },
        ],
        width: 4_000_000,
        height: 400,
        priorityPersonId: null,
      },
    ];

    for (const scenario of scenarios) {
      const visibleIds = new Set(scenario.nodes.map((n) => n.person.id));
      const actual = computeKinshipLoomLabelPlacements({
        nodes: scenario.nodes,
        visiblePersonIds: visibleIds,
        width: scenario.width,
        height: scenario.height,
        priorityPersonId: scenario.priorityPersonId,
      });
      const expected = brutePlace(
        scenario.nodes,
        visibleIds,
        scenario.width,
        scenario.height,
        scenario.priorityPersonId
      );
      expect([...actual.entries()]).toEqual([...expected.entries()]);
    }
  });

  it('spatialCellKey avoids collisions at -2^25 and beyond safe-integer bounds', () => {
    const fastKey = spatialCellKey(-16_384, -16_384);
    const edgeKey = spatialCellKey(-33_554_432, -33_554_432);
    const hugeA = spatialCellKey(100_000_000, 100_000_000);
    const hugeB = spatialCellKey(100_000_000, 100_000_001);
    expect(edgeKey).not.toBe(fastKey);
    expect(hugeA).not.toBe(hugeB);
    expect(edgeKey).toBe('-33554432,-33554432');
    expect(hugeB).toBe('100000000,100000001');
  });
});
