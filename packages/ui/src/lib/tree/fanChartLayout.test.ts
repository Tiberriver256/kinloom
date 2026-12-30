import type { KinshipEdge, Person } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  buildFanChartModel,
  FAN_MAX_GENERATIONS,
  FAN_MIN_GENERATIONS,
  resolveDefaultFanFocalPerson,
} from './fanChartLayout.js';

function makePerson(
  id: string,
  full_name: string,
  birth_year: number | null,
  death_year: number | null = null
): Person {
  const parts = full_name.split(' ');
  return {
    id,
    slug: id,
    full_name,
    given_name: parts[0] ?? full_name,
    surname: parts.at(-1) ?? '',
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'ancestor',
    branch: 'main',
    birth_edtf: birth_year ? String(birth_year) : '',
    death_edtf: death_year ? String(death_year) : '',
    birth_year,
    death_year,
    portrait_url: null,
    event_count: 1,
    primary_place_id: null,
  };
}

describe('fanChartLayout', () => {
  const people: Person[] = [
    makePerson('p_gp_pp', 'William Alden', 1840, 1910),
    makePerson('p_gm_pp', 'Sarah Cole', 1844, 1918),
    makePerson('p_gp_mm', 'Henry Shaw', 1848, 1920),
    makePerson('p_gm_mm', 'Clara Mead', 1852, 1925),
    makePerson('p_father', 'Arthur Alden', 1875, 1952),
    makePerson('p_mother', 'Martha Shaw', 1878, 1960),
    makePerson('p_focal', 'Edward Alden', 1905, 1984),
    makePerson('p_spouse', 'Eleanor Brooks', 1908, 1990),
    makePerson('p_child', 'Thomas Alden', 1935, 2015),
    makePerson('p_orphan', 'Isolated Relative', 1900, 1970),
  ];

  const kinship: KinshipEdge[] = [
    { from: 'p_gp_pp', to: 'p_father', relation: 'parent' },
    { from: 'p_gm_pp', to: 'p_father', relation: 'parent' },
    { from: 'p_gp_mm', to: 'p_mother', relation: 'parent' },
    { from: 'p_gm_mm', to: 'p_mother', relation: 'parent' },
    { from: 'p_father', to: 'p_focal', relation: 'parent' },
    { from: 'p_mother', to: 'p_focal', relation: 'parent' },
    { from: 'p_focal', to: 'p_spouse', relation: 'spouse' },
    { from: 'p_focal', to: 'p_child', relation: 'parent' },
    { from: 'p_spouse', to: 'p_child', relation: 'parent' },
  ];

  it('picks the person with the richest documented ancestor fan by default', () => {
    const chosen = resolveDefaultFanFocalPerson({ people, kinship });
    expect(chosen?.id).toBe('p_child');
  });

  it('respects preferredPersonId when provided', () => {
    const chosen = resolveDefaultFanFocalPerson({ people, kinship, preferredPersonId: 'p_focal' });
    expect(chosen?.id).toBe('p_focal');
  });

  it('builds Ahnentafel wedges with spouses and children for the focal person', () => {
    const model = buildFanChartModel({
      people,
      kinship,
      focalPersonId: 'p_focal',
      maxGenerations: 3,
    });

    expect(model.focalPerson?.id).toBe('p_focal');
    expect(model.documentedAncestorCount).toBe(6);
    expect(model.populatedDepth).toBe(2);
    expect(model.maxGenerations).toBe(FAN_MIN_GENERATIONS);
    expect(model.spouses.map((s) => s.id)).toEqual(['p_spouse']);
    expect(model.children.map((c) => c.id)).toEqual(['p_child']);

    const fatherWedge = model.wedges.find((w) => w.ahnentafel === 2);
    const motherWedge = model.wedges.find((w) => w.ahnentafel === 3);
    expect(fatherWedge?.person?.id).toBe('p_father');
    expect(motherWedge?.person?.id).toBe('p_mother');
  });

  it('clamps maxGenerations to supported ring bounds', () => {
    const model = buildFanChartModel({
      people,
      kinship,
      focalPersonId: 'p_child',
      maxGenerations: 99,
    });
    expect(model.maxGenerations).toBeLessThanOrEqual(FAN_MAX_GENERATIONS);
    expect(model.maxGenerations).toBeGreaterThanOrEqual(FAN_MIN_GENERATIONS);
  });

  it('handles empty archives, deep 5-generation radial wedges, 3rd-gen name wrapping, parent ordering ties, and cycle guards', () => {
    // Empty / all-living-redacted archive returns null focalPerson
    const emptyModel = buildFanChartModel({ people: [], kinship: [], focalPersonId: null });
    expect(emptyModel.focalPerson).toBeNull();
    expect(emptyModel.wedges).toEqual([]);

    // Build a 5-generation ancestor tree (gen 0..5) covering every ring, quadrant, Gen 3 long/short split, Gen 4/5 radial rotation
    const deepPeople: Person[] = [
      makePerson('g0', 'Focal Alder', 1950, 2020),
      makePerson('g1_f', 'Father Alder', 1920, 1990),
      makePerson('g1_m', 'Mother Shaw', 1922, 1995),
      makePerson('g2_ff', 'Grandfather Alder', 1890, 1960),
      makePerson('g2_fm', 'Grandmother Cole', 1892, 1965),
      makePerson('g2_mf', 'Grandfather Shaw', 1894, 1968),
      makePerson('g2_mm', 'Grandmother Mead', 1896, 1970),
      // Gen 3: one long multi-word name (>15 chars -> splits displayName + secondaryName) and one short name
      makePerson('g3_fff', 'Bartholomew Edward Alder', 1860, 1930),
      makePerson('g3_ffm', 'Ann Cole', 1862, 1932),
      makePerson('g3_mmm', 'Elizabeth Caroline Mead', 1864, 1935),
      // Gen 4: one with unrecorded dates and one with dates
      makePerson('g4_ffff', 'Nathaniel Alder', null, null),
      makePerson('g4_mmmm', 'Margaret Mead', 1835, 1905),
      // Gen 5: left half (midAngle < -90) and right half (midAngle > -90) radial labels
      makePerson('g5_fffff', 'Christopher Alexander Alder', 1800, 1870),
      makePerson('g5_mmmmm', 'Catherine Wilhelmina Mead', 1802, 1872),
    ];
    const deepKinship: KinshipEdge[] = [
      // Put mother before father to exercise bMatches && !aMatches swap
      { from: 'g1_m', to: 'g0', relation: 'parent' },
      { from: 'g1_f', to: 'g0', relation: 'parent' },
      // Equal surname tie-break -> fallback to id.localeCompare
      { from: 'g2_fm', to: 'g1_f', relation: 'parent' },
      { from: 'g2_ff', to: 'g1_f', relation: 'parent' },
      { from: 'g2_mf', to: 'g1_m', relation: 'parent' },
      { from: 'g2_mm', to: 'g1_m', relation: 'parent' },
      { from: 'g3_fff', to: 'g2_ff', relation: 'parent' },
      { from: 'g3_ffm', to: 'g2_ff', relation: 'parent' },
      // Single parent case
      { from: 'g3_mmm', to: 'g2_mm', relation: 'parent' },
      { from: 'g4_ffff', to: 'g3_fff', relation: 'parent' },
      { from: 'g4_mmmm', to: 'g3_mmm', relation: 'parent' },
      { from: 'g5_fffff', to: 'g4_ffff', relation: 'parent' },
      { from: 'g5_mmmmm', to: 'g4_mmmm', relation: 'parent' },
      // Cycle edge back to focal person should be ignored cleanly
      { from: 'g0', to: 'g5_fffff', relation: 'parent' },
    ];

    const deepModel = buildFanChartModel({
      people: deepPeople,
      kinship: deepKinship,
      focalPersonId: 'g0',
      maxGenerations: 5,
    });
    expect(deepModel.populatedDepth).toBe(5);
    expect(deepModel.maxGenerations).toBe(5);
    expect(deepModel.documentedAncestorCount).toBe(13);

    const g3Long = deepModel.wedges.find((w) => w.person?.id === 'g3_fff');
    expect(g3Long?.secondaryName).toBe('Alder');
    const g3Short = deepModel.wedges.find((w) => w.person?.id === 'g3_ffm');
    expect(g3Short?.secondaryName).toBeNull();
    const g4NoDates = deepModel.wedges.find((w) => w.person?.id === 'g4_ffff');
    expect(g4NoDates?.lifespanLabel).toBe('');
    expect(g4NoDates?.textOrientation).toBe('radial');
    const g5Left = deepModel.wedges.find((w) => w.person?.id === 'g5_fffff');
    const g5Right = deepModel.wedges.find((w) => w.person?.id === 'g5_mmmmm');
    expect(g5Left?.textOrientation).toBe('radial');
    expect(g5Right?.textOrientation).toBe('radial');
    expect(g5Left?.lifespanLabel).toBe('');
  });
});
