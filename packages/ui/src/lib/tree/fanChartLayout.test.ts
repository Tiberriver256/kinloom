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
});
