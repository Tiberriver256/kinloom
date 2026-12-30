import { describe, expect, it } from 'vitest';
import type { ArchiveBundle, ArchiveEvent, Person, Place } from '../schemas/entities.js';
import { preparePrintArchive, renderArchivalWallPrint } from './index.js';

function makePerson(id: string, fullName: string, extra: Partial<Person> = {}): Person {
  return {
    id,
    slug: id,
    full_name: fullName,
    given_name: fullName.split(' ')[0] ?? 'A',
    surname: fullName.split(' ').slice(-1)[0] ?? 'B',
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'direct',
    birth_edtf: extra.birth_year ? String(extra.birth_year) : '',
    death_edtf: extra.death_year ? String(extra.death_year) : '',
    portrait_url: null,
    thumb_url: null,
    birth_year: null,
    death_year: null,
    event_count: 0,
    primary_place_id: null,
    ...extra,
  };
}

function makePlace(id: string, name: string, extra: Partial<Place> = {}): Place {
  return {
    id,
    slug: id,
    name,
    full_name: name,
    place_type: 'town',
    parent_id: null,
    lat: 42.0,
    lng: -83.0,
    photo_url: null,
    photo_caption: null,
    ...extra,
  };
}

describe('preparePrintArchive & wall print edge-case branches', () => {
  it('handles disconnected undated components, focal tie-breakers, country-only ancestors, trajectory priority dedup, and >12 milestone events', () => {
    const places: Place[] = [
      makePlace('pl_country', 'Scotland', { place_type: 'country', lat: 56.4, lng: -4.2 }),
      makePlace('pl_parish', 'Aberdeen Parish', {
        place_type: 'town',
        parent_id: 'pl_country',
        photo_url: 'https://archive.example/aberdeen.jpg',
        photo_caption: 'Aberdeen Harbor',
      }),
      makePlace('pl_state', 'Virginia', { place_type: 'state', lat: 37.5, lng: -78.5 }),
      makePlace('pl_county', 'Augusta County', {
        place_type: 'county',
        parent_id: 'pl_state',
        lat: 38.1,
        lng: -79.1,
      }),
      makePlace('pl_town', 'Staunton', {
        place_type: 'town',
        parent_id: 'pl_county',
        lat: 38.15,
        lng: -79.07,
        photo_url: 'staunton.jpg',
      }),
    ];

    const people: Person[] = [
      makePerson('p_a', 'Alice Tie', {
        birth_year: 1750,
        death_year: 1820,
        thumb_url: 'thumb-a.jpg',
        primary_place_id: 'pl_parish',
      }),
      makePerson('p_b', 'Bob Tie', {
        birth_year: 1750,
        death_year: 1820,
        thumb_url: 'thumb-b.jpg',
        primary_place_id: 'pl_town',
      }),
      // Disconnected component with same anchor year (delta === 0) and one with null birth_year
      makePerson('p_c', 'Clara Disconnected', {
        birth_year: 1750,
        death_year: 1810,
        primary_place_id: 'pl_town',
      }),
      makePerson('p_d', 'David Undated', { birth_year: null, death_year: null, primary_place_id: null }),
    ];

    const events: ArchiveEvent[] = Array.from({ length: 16 }, (_, idx) => ({
      id: `ev_${idx}`,
      title: `Historical Family Milestone Event Number ${idx} With A Very Long Archival Title`,
      scope: idx % 3 === 0 ? 'national' : idx % 2 === 0 ? 'family' : 'personal',
      event_kind: idx === 0 ? 'residence_anchor' : 'point_event',
      category: idx === 1 ? 'homestead' : 'migration',
      edtf_date: String(1755 + idx * 6),
      display_date: `Long Archival Display Date Description Number ${idx} For Testing Truncation`,
      year: 1755 + idx * 6,
      time_min: null,
      time_max: null,
      place_id: idx % 4 === 0 ? null : idx % 2 === 0 ? 'pl_parish' : 'pl_town',
      summary: 'Summary',
      severity_rank: idx % 2 === 0 ? 4 : null,
      participants: [{ person_id: idx % 2 === 0 ? 'p_a' : 'p_b', role: idx === 2 ? 'witness' : 'principal' }],
      sources: [],
    }));

    const bundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-11-28T00:00:00Z',
        counts: {
          people: people.length,
          living_redacted: 0,
          events: events.length,
          residence_spans: 2,
          places: places.length,
          sources: 0,
        },
      },
      people,
      events,
      residence_spans: [
        // Same year as ev_0 (1755) with higher prio (3 vs 2) to exercise dedup replacement
        {
          id: 'sp_1',
          person_id: 'p_a',
          place_id: 'pl_town',
          time_min: 1755,
          time_max: 1790,
          start_year: 1755,
          end_year: 1790,
          confidence_tier: 'Confirmed',
          from_event_id: 'ev_0',
          to_event_id: 'ev_1',
        },
        {
          id: 'sp_null',
          person_id: 'p_a',
          place_id: 'pl_parish',
          time_min: 0,
          time_max: 0,
          start_year: null,
          end_year: null,
          confidence_tier: 'Inferred',
          from_event_id: 'ev_0',
          to_event_id: 'ev_0',
        },
      ],
      places,
      place_ancestors: { pl_parish: ['pl_country'] },
      kinship: [],
      sources: [],
    };

    const prepared = preparePrintArchive(bundle, { mediaBaseUrl: 'https://cdn.example/' });
    expect(prepared.focalPerson?.id).toBe('p_a');
    expect(prepared.milestoneEvents.length).toBeLessThanOrEqual(14);
    expect(prepared.placeFrieze.length).toBeGreaterThanOrEqual(2);

    const rendered = renderArchivalWallPrint(bundle, {
      preset: 'spacetime-tapestry',
      mediaBaseUrl: 'https://cdn.example/',
    });
    expect(rendered.svg).toContain('Aberdeen Harbor');
  });

  function makeMinimalBundle(people: Person[], kinship: ArchiveBundle['kinship']): ArchiveBundle {
    return {
      meta: {
        build_mode: 'public',
        generated_at: '2026-11-28T00:00:00Z',
        counts: {
          people: people.length,
          living_redacted: 0,
          events: 0,
          residence_spans: 0,
          places: 0,
          sources: 0,
        },
      },
      people,
      events: [],
      residence_spans: [],
      places: [],
      place_ancestors: {},
      kinship,
      sources: [],
    };
  }

  it('counts distinct ancestors and descendants without double-counting in diamond pedigree-collapse DAGs', () => {
    // Component A: diamond with pedigree collapse on both ancestors and descendants.
    // a_mid has 3 unique ancestors (a_ggp, a_gp1, a_gp2 — 4 paths) and 3 unique descendants (a_c1, a_c2, a_ggc — 4 paths).
    // Component B: non-collapsed tree where b_mid has 3 unique ancestors and 4 unique descendants.
    // If diamond paths were double-counted, a_mid would appear to have 4 ancestors and 4 descendants and beat b_mid.
    const people: Person[] = [
      makePerson('a_ggp', 'Alex Founder', { birth_year: 1700, death_year: 1770 }),
      makePerson('a_gp1', 'Blair Branch', { birth_year: 1730, death_year: 1800 }),
      makePerson('a_gp2', 'Casey Branch', { birth_year: 1730, death_year: 1800 }),
      makePerson('a_mid', 'Devon Diamond', { birth_year: 1760, death_year: 1830 }),
      makePerson('a_c1', 'Ellis Child', { birth_year: 1790, death_year: 1860 }),
      makePerson('a_c2', 'Finley Child', { birth_year: 1790, death_year: 1860 }),
      makePerson('a_ggc', 'Gray Leaf', { birth_year: 1820, death_year: 1890 }),

      makePerson('b_ggp', 'Harper Founder', { birth_year: 1700, death_year: 1770 }),
      makePerson('b_gp1', 'Indigo Branch', { birth_year: 1730, death_year: 1800 }),
      makePerson('b_gp2', 'Jordan Branch', { birth_year: 1730, death_year: 1800 }),
      makePerson('b_mid', 'Kendall Tree', { birth_year: 1760, death_year: 1830 }),
      makePerson('b_sp', 'Logan Spouse', { birth_year: 1760, death_year: 1830 }),
      makePerson('b_sp_p', 'Morgan Inlaw', { birth_year: 1730, death_year: 1800 }),
      makePerson('b_c1', 'Noah Child', { birth_year: 1790, death_year: 1860 }),
      makePerson('b_c2', 'Oakley Child', { birth_year: 1790, death_year: 1860 }),
      makePerson('b_c3', 'Parker Child', { birth_year: 1790, death_year: 1860 }),
      makePerson('b_ggc', 'Quinn Leaf', { birth_year: 1820, death_year: 1890 }),
    ];

    const kinship: ArchiveBundle['kinship'] = [
      // Diamond A
      { from: 'a_ggp', to: 'a_gp1', relation: 'parent' },
      { from: 'a_ggp', to: 'a_gp2', relation: 'parent' },
      { from: 'a_gp1', to: 'a_mid', relation: 'parent' },
      { from: 'a_gp2', to: 'a_mid', relation: 'parent' },
      { from: 'a_mid', to: 'a_c1', relation: 'parent' },
      { from: 'a_mid', to: 'a_c2', relation: 'parent' },
      { from: 'a_c1', to: 'a_ggc', relation: 'parent' },
      { from: 'a_c2', to: 'a_ggc', relation: 'parent' },
      // Tree B (no spouse bonus needed, give a_mid no spouse and b_mid spouse only for spouse-ancestor check)
      { from: 'b_ggp', to: 'b_gp1', relation: 'parent' },
      { from: 'b_gp1', to: 'b_mid', relation: 'parent' },
      { from: 'b_gp2', to: 'b_mid', relation: 'parent' },
      { from: 'b_mid', to: 'b_c1', relation: 'parent' },
      { from: 'b_mid', to: 'b_c2', relation: 'parent' },
      { from: 'b_mid', to: 'b_c3', relation: 'parent' },
      { from: 'b_c1', to: 'b_ggc', relation: 'parent' },
      { from: 'b_mid', to: 'b_sp', relation: 'spouse' },
      { from: 'b_sp_p', to: 'b_sp', relation: 'parent' },
    ];

    // First verify without spouse bonus by checking diamond component alone with explicit focal
    const diamondOnly = preparePrintArchive(makeMinimalBundle(people.slice(0, 7), kinship.slice(0, 8)));
    expect(diamondOnly.focalPerson?.id).toBe('a_mid');
    const aMid = diamondOnly.byId.get('a_mid');
    expect(aMid?.isFocal).toBe(true);
    expect(aMid?.isDirectLine).toBe(true);
    expect(aMid?.isDirectAncestor).toBe(false);
    expect(aMid?.isDirectDescendant).toBe(false);
    for (const id of ['a_ggp', 'a_gp1', 'a_gp2']) {
      expect(diamondOnly.byId.get(id)?.isDirectAncestor).toBe(true);
      expect(diamondOnly.byId.get(id)?.isDirectDescendant).toBe(false);
      expect(diamondOnly.byId.get(id)?.isDirectLine).toBe(true);
    }
    for (const id of ['a_c1', 'a_c2', 'a_ggc']) {
      expect(diamondOnly.byId.get(id)?.isDirectDescendant).toBe(true);
      expect(diamondOnly.byId.get(id)?.isDirectAncestor).toBe(false);
      expect(diamondOnly.byId.get(id)?.isDirectLine).toBe(true);
    }

    // Now verify combined archive selects b_mid and flags spouse ancestors accurately
    const combined = preparePrintArchive(makeMinimalBundle(people, kinship));
    expect(combined.focalPerson?.id).toBe('b_mid');
    expect(combined.focalSpouse?.id).toBe('b_sp');
    expect(combined.byId.get('b_sp')?.isFocalSpouse).toBe(true);
    expect(combined.byId.get('b_sp')?.isSpouseAncestor).toBe(true);
    expect(combined.byId.get('b_sp_p')?.isSpouseAncestor).toBe(true);
    expect(combined.byId.get('a_mid')?.isDirectLine).toBe(false);
  });

  it('handles deep chains spanning multiple 32-bit batches with exact focal tie-breaking and direct-line flags', () => {
    const count = 70;
    const people: Person[] = [];
    const kinship: ArchiveBundle['kinship'] = [];
    for (let i = 0; i < count; i += 1) {
      const id = `c_${String(i).padStart(2, '0')}`;
      people.push(
        makePerson(id, `Chain Person ${i}`, { birth_year: 1500 + i * 5, death_year: 1570 + i * 5 })
      );
      if (i > 0) {
        kinship.push({ from: `c_${String(i - 1).padStart(2, '0')}`, to: id, relation: 'parent' });
      }
    }

    const prepared = preparePrintArchive(makeMinimalBundle(people, kinship));
    // c_34 (34 anc, 35 desc) and c_35 (35 anc, 34 desc) tie on score; c_34 < c_35 wins
    expect(prepared.focalPerson?.id).toBe('c_34');
    for (let i = 0; i < count; i += 1) {
      const id = `c_${String(i).padStart(2, '0')}`;
      const person = prepared.byId.get(id);
      expect(person?.isDirectLine).toBe(true);
      expect(person?.isDirectAncestor).toBe(i < 34);
      expect(person?.isDirectDescendant).toBe(i > 34);
      expect(person?.isFocal).toBe(i === 34);
    }
  });

  it('handles disconnected components, equal-score tie-breaking, explicit focalPersonId, and empty archives', () => {
    const people: Person[] = [
      makePerson('b_1', 'Rowan One', { birth_year: 1800, death_year: 1870 }),
      makePerson('b_2', 'Rowan Two', { birth_year: 1830, death_year: 1900 }),
      makePerson('b_3', 'Rowan Three', { birth_year: 1860, death_year: 1930 }),
      makePerson('a_1', 'Sidney One', { birth_year: 1800, death_year: 1870 }),
      makePerson('a_2', 'Sidney Two', { birth_year: 1830, death_year: 1900 }),
      makePerson('a_3', 'Sidney Three', { birth_year: 1860, death_year: 1930 }),
    ];
    const kinship: ArchiveBundle['kinship'] = [
      { from: 'b_1', to: 'b_2', relation: 'parent' },
      { from: 'b_2', to: 'b_3', relation: 'parent' },
      { from: 'a_1', to: 'a_2', relation: 'parent' },
      { from: 'a_2', to: 'a_3', relation: 'parent' },
    ];
    const bundle = makeMinimalBundle(people, kinship);

    // Equal score between b_2 (listed first) and a_2: lexicographic tie-breaker selects a_2
    const auto = preparePrintArchive(bundle);
    expect(auto.focalPerson?.id).toBe('a_2');
    expect(auto.byId.get('a_1')?.isDirectAncestor).toBe(true);
    expect(auto.byId.get('a_3')?.isDirectDescendant).toBe(true);
    expect(auto.byId.get('b_2')?.isDirectLine).toBe(false);

    // Explicit focalPersonId selects b_2 and marks only component B as direct line
    const explicit = preparePrintArchive(bundle, { focalPersonId: 'b_2' });
    expect(explicit.focalPerson?.id).toBe('b_2');
    expect(explicit.byId.get('b_1')?.isDirectAncestor).toBe(true);
    expect(explicit.byId.get('b_3')?.isDirectDescendant).toBe(true);
    expect(explicit.byId.get('a_2')?.isDirectLine).toBe(false);

    // Missing focalPersonId falls back to automatic selection
    const fallback = preparePrintArchive(bundle, { focalPersonId: 'missing_id' });
    expect(fallback.focalPerson?.id).toBe('a_2');

    // Empty archive returns null focalPerson
    const empty = preparePrintArchive(makeMinimalBundle([], []));
    expect(empty.focalPerson).toBeNull();
    expect(empty.people).toHaveLength(0);
  });

  it('handles cyclic kinship graphs and self-loops safely without counting self', () => {
    const people: Person[] = [
      makePerson('cyc_b', 'Taylor Two', { birth_year: 1800, death_year: 1870 }),
      makePerson('cyc_a', 'Taylor One', { birth_year: 1800, death_year: 1870 }),
      makePerson('cyc_c', 'Taylor Three', { birth_year: 1800, death_year: 1870 }),
      makePerson('cyc_tail', 'Taylor Tail', { birth_year: 1830, death_year: 1900 }),
      makePerson('solo', 'Zhang Solo', { birth_year: 1800, death_year: 1870 }),
    ];
    const kinship: ArchiveBundle['kinship'] = [
      { from: 'cyc_a', to: 'cyc_b', relation: 'parent' },
      { from: 'cyc_b', to: 'cyc_c', relation: 'parent' },
      { from: 'cyc_c', to: 'cyc_a', relation: 'parent' },
      { from: 'cyc_a', to: 'cyc_a', relation: 'parent' }, // self-loop
      { from: 'cyc_c', to: 'cyc_tail', relation: 'parent' },
      { from: 'solo', to: 'solo', relation: 'parent' }, // isolated self-loop
    ];

    const prepared = preparePrintArchive(makeMinimalBundle(people, kinship));
    // cyc_a, cyc_b, cyc_c all share the SCC (2 ancestors, 3 descendants); cyc_a wins tie-break
    expect(prepared.focalPerson?.id).toBe('cyc_a');
    expect(prepared.byId.get('cyc_a')?.isFocal).toBe(true);
    expect(prepared.byId.get('cyc_a')?.isDirectAncestor).toBe(false);
    expect(prepared.byId.get('cyc_a')?.isDirectDescendant).toBe(false);
    expect(prepared.byId.get('cyc_a')?.isDirectLine).toBe(true);

    // Other cycle members are both reachable ancestors and descendants of cyc_a
    for (const id of ['cyc_b', 'cyc_c']) {
      expect(prepared.byId.get(id)?.isDirectAncestor).toBe(true);
      expect(prepared.byId.get(id)?.isDirectDescendant).toBe(true);
      expect(prepared.byId.get(id)?.isDirectLine).toBe(true);
    }
    expect(prepared.byId.get('cyc_tail')?.isDirectDescendant).toBe(true);
    expect(prepared.byId.get('cyc_tail')?.isDirectAncestor).toBe(false);
    expect(prepared.byId.get('solo')?.isDirectLine).toBe(false);
  });

  it('merges >8 place bands deterministically across weight, earliest-year, score, undated, and far-geo tie-breaks', () => {
    const places: Place[] = [
      // Two distant anchors (>80 deg longitude apart) to exercise the >=80 geo cap and transition boost
      makePlace('reg_01', 'Alpha', { place_type: 'state', lat: 40, lng: -120 }),
      makePlace('reg_02', 'Beta', { place_type: 'state', lat: 40, lng: 10 }),
      // Identical weights/years/coords to exercise exact score ties broken by compareVictim
      makePlace('reg_03', 'Gamma', { place_type: 'state', lat: 42, lng: -80 }),
      makePlace('reg_04', 'Delta', { place_type: 'state', lat: 42, lng: -80 }),
      makePlace('reg_05', 'Epsilon', { place_type: 'state', lat: 42, lng: -80 }),
      makePlace('reg_06', 'Zeta', { place_type: 'state', lat: 42, lng: -80 }),
      makePlace('reg_07', 'Eta', { place_type: 'state', lat: 42, lng: -80 }),
      makePlace('reg_08', 'Theta', { place_type: 'state', lat: 42, lng: -80 }),
      // Undated + zero-coord victims and targets to exercise empty-years and missing-centroid paths
      makePlace('reg_09', 'Iota', { place_type: 'state', lat: 0, lng: 0 }),
      makePlace('reg_10', 'Kappa', { place_type: 'state', lat: 0, lng: 0 }),
      makePlace('reg_11', 'Lambda', { place_type: 'state', lat: 42, lng: -80 }),
      // Lowest-weight victim placed last in insertion order (minIdx === lastIdx) with interleaved years
      makePlace('reg_12', 'Mu', { place_type: 'state', lat: 42, lng: -80 }),
    ];

    const people: Person[] = [
      makePerson('p_01', 'Alex Alpha', { birth_year: 1750, death_year: 1820, primary_place_id: 'reg_01' }),
      makePerson('p_02', 'Alex Beta', { birth_year: 1760, death_year: 1830, primary_place_id: 'reg_02' }),
      makePerson('p_03', 'Alex Gamma', { birth_year: 1800, death_year: 1870, primary_place_id: 'reg_03' }),
      makePerson('p_04', 'Alex Delta', { birth_year: 1800, death_year: 1870, primary_place_id: 'reg_04' }),
      makePerson('p_05', 'Alex Epsilon', {
        birth_year: 1800,
        death_year: 1870,
        primary_place_id: 'reg_05',
      }),
      makePerson('p_06', 'Alex Zeta', { birth_year: 1800, death_year: 1870, primary_place_id: 'reg_06' }),
      makePerson('p_07', 'Alex Eta', { birth_year: 1800, death_year: 1870, primary_place_id: 'reg_07' }),
      makePerson('p_08', 'Alex Theta', { birth_year: 1800, death_year: 1870, primary_place_id: 'reg_08' }),
      // Undated people in reg_09 and reg_10 (years.length === 0)
      makePerson('p_09', 'Alex Iota', { birth_year: null, death_year: null, primary_place_id: 'reg_09' }),
      makePerson('p_10', 'Alex Kappa', { birth_year: null, death_year: null, primary_place_id: 'reg_10' }),
      // Victim with later earliestYear tying weight with reg_09/reg_10
      makePerson('p_11', 'Alex Lambda', {
        birth_year: 1880,
        death_year: 1940,
        primary_place_id: 'reg_11',
      }),
      // Multiple people in reg_03..reg_08 so reg_09..reg_12 are merged into them
      makePerson('p_12', 'Blair Gamma', { birth_year: 1805, death_year: 1875, primary_place_id: 'reg_03' }),
      makePerson('p_13', 'Blair Delta', { birth_year: 1805, death_year: 1875, primary_place_id: 'reg_04' }),
      makePerson('p_14', 'Blair Epsilon', {
        birth_year: 1805,
        death_year: 1875,
        primary_place_id: 'reg_05',
      }),
      makePerson('p_15', 'Blair Zeta', { birth_year: 1805, death_year: 1875, primary_place_id: 'reg_06' }),
      makePerson('p_16', 'Blair Eta', { birth_year: 1805, death_year: 1875, primary_place_id: 'reg_07' }),
      makePerson('p_17', 'Blair Theta', { birth_year: 1805, death_year: 1875, primary_place_id: 'reg_08' }),
      makePerson('p_18', 'Blair Alpha', { birth_year: 1755, death_year: 1825, primary_place_id: 'reg_01' }),
      makePerson('p_19', 'Blair Beta', { birth_year: 1765, death_year: 1835, primary_place_id: 'reg_02' }),
    ];

    const events: ArchiveEvent[] = [
      // Give reg_12 weight 1 (strictly smallest, at last index) and reg_03 interleaved years
      {
        id: 'ev_mu_1',
        title: 'Mu Event',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'residence',
        edtf_date: '1802',
        display_date: '1802',
        year: 1802,
        time_min: null,
        time_max: null,
        place_id: 'reg_12',
        summary: 'Mu summary',
        severity_rank: null,
        participants: [{ person_id: 'p_03', role: 'principal' }],
        sources: [],
      },
      {
        id: 'ev_gamma_late',
        title: 'Gamma Late Event',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'residence',
        edtf_date: '1820',
        display_date: '1820',
        year: 1820,
        time_min: null,
        time_max: null,
        place_id: 'reg_03',
        summary: 'Gamma late',
        severity_rank: null,
        participants: [{ person_id: 'p_03', role: 'principal' }],
        sources: [],
      },
      // Give reg_10 extra weight so reg_09 (undated) merges into reg_10 (undated) first, then reg_11 (dated) merges into undated reg_10
      {
        id: 'ev_kappa_undated',
        title: 'Kappa Undated',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'residence',
        edtf_date: '',
        display_date: '',
        year: null,
        time_min: null,
        time_max: null,
        place_id: 'reg_10',
        summary: 'Kappa undated',
        severity_rank: null,
        participants: [{ person_id: 'p_10', role: 'principal' }],
        sources: [],
      },
    ];

    const residence_spans: ArchiveBundle['residence_spans'] = [
      // Repeated transitions between reg_11 and reg_01 (and reg_01 <-> reg_02) to exercise transition adjacency map
      {
        id: 'sp_t1',
        person_id: 'p_01',
        place_id: 'reg_01',
        time_min: 1760,
        time_max: 1770,
        start_year: 1760,
        end_year: 1770,
        confidence_tier: 'Confirmed',
        from_event_id: 'evt_span_from',
        to_event_id: 'evt_span_to',
      },
      {
        id: 'sp_t2',
        person_id: 'p_01',
        place_id: 'reg_02',
        time_min: 1770,
        time_max: 1780,
        start_year: 1770,
        end_year: 1780,
        confidence_tier: 'Confirmed',
        from_event_id: 'evt_span_from',
        to_event_id: 'evt_span_to',
      },
      {
        id: 'sp_t3',
        person_id: 'p_01',
        place_id: 'reg_01',
        time_min: 1780,
        time_max: 1790,
        start_year: 1780,
        end_year: 1790,
        confidence_tier: 'Confirmed',
        from_event_id: 'evt_span_from',
        to_event_id: 'evt_span_to',
      },
      {
        id: 'sp_t4',
        person_id: 'p_02',
        place_id: 'reg_02',
        time_min: 1780,
        time_max: 1790,
        start_year: 1780,
        end_year: 1790,
        confidence_tier: 'Confirmed',
        from_event_id: 'evt_span_from',
        to_event_id: 'evt_span_to',
      },
    ];

    const bundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-12-29T00:00:00Z',
        counts: {
          people: people.length,
          living_redacted: 0,
          events: events.length,
          residence_spans: residence_spans.length,
          places: places.length,
          sources: 0,
        },
      },
      people,
      events,
      residence_spans,
      places,
      place_ancestors: {},
      kinship: [],
      sources: [],
    };

    const prepared = preparePrintArchive(bundle);
    expect(prepared.placeBands).toHaveLength(8);
    // Every original place id is assigned to one of the 8 surviving bands
    const assignedPlaces = new Set<string>();
    for (const band of prepared.placeBands) {
      for (const pid of band.placeIds) {
        assignedPlaces.add(pid);
      }
    }
    expect(assignedPlaces.size).toBe(12);
    // reg_01 (1750) and reg_02 (1760) lead the chronological band order
    expect(prepared.placeBands[0]?.title).toBe('ALPHA');
    expect(prepared.placeBands[1]?.title).toBe('BETA');
    // reg_12 (Mu, weight 1, year 1802) ties across Delta/Epsilon/Zeta/Eta/Theta; lowest key reg_04 (Delta) wins
    const deltaBand = prepared.placeBands.find((b) => b.placeIds.has('reg_04'));
    expect(deltaBand?.placeIds.has('reg_12')).toBe(true);
    expect(deltaBand?.title).toBe('DELTA & MU');
    // Undated reg_09 (weight 2) merges into undated reg_10 (weight 3), which later merges into Delta/Epsilon/etc.
    const iotaBand = prepared.placeBands.find((b) => b.placeIds.has('reg_09'));
    expect(iotaBand?.placeIds.has('reg_10')).toBe(true);
    // Running twice produces byte-identical band structure
    const secondRun = preparePrintArchive(bundle);
    expect(secondRun.placeBands.map((b) => [b.id, b.title, [...b.placeIds]])).toEqual(
      prepared.placeBands.map((b) => [b.id, b.title, [...b.placeIds]])
    );
  });

  it('merges a band with >130,000 coordinates and years without hitting V8 spread argument-stack limits', () => {
    const places: Place[] = Array.from({ length: 9 }, (_, i) =>
      makePlace(`big_reg_${i}`, `Big Region ${i}`, {
        place_type: 'state',
        lat: 35 + i * 0.5,
        lng: -90 + i * 0.5,
      })
    );
    const people: Person[] = Array.from({ length: 9 }, (_, i) =>
      makePerson(`bp_${i}`, `Zhang Member ${i}`, {
        birth_year: 1800 + i * 5,
        death_year: 1870 + i * 5,
        primary_place_id: `big_reg_${i}`,
      })
    );
    const residence_spans: ArchiveBundle['residence_spans'] = [];
    for (let r = 0; r < 8; r += 1) {
      const templateSpan: ArchiveBundle['residence_spans'][number] = {
        id: `bs_${r}`,
        person_id: `bp_${r}`,
        place_id: `big_reg_${r}`,
        time_min: 0,
        time_max: 0,
        start_year: null,
        end_year: null,
        confidence_tier: 'Confirmed',
        from_event_id: 'evt_span_from',
        to_event_id: 'evt_span_to',
      };
      for (let s = 0; s < 43_500; s += 1) {
        residence_spans.push(templateSpan);
      }
    }
    const earlyEvent: ArchiveEvent = {
      id: 'bev_early',
      title: 'Archive Entry',
      scope: 'personal',
      event_kind: 'point_event',
      category: 'residence',
      edtf_date: '1810',
      display_date: '1810',
      year: 1810,
      time_min: null,
      time_max: null,
      place_id: 'big_reg_8',
      summary: '',
      severity_rank: null,
      participants: [],
      sources: [],
    };
    const lateEvent: ArchiveEvent = {
      ...earlyEvent,
      id: 'bev_late',
      edtf_date: '1860',
      display_date: '1860',
      year: 1860,
    };
    const events: ArchiveEvent[] = new Array<ArchiveEvent>(130_000);
    for (let i = 0; i < 130_000; i += 1) {
      events[i] = i % 2 === 0 ? earlyEvent : lateEvent;
    }

    const bundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-12-29T00:00:00Z',
        counts: {
          people: people.length,
          living_redacted: 0,
          events: events.length,
          residence_spans: residence_spans.length,
          places: places.length,
          sources: 0,
        },
      },
      people,
      events,
      residence_spans,
      places,
      place_ancestors: {},
      kinship: [],
      sources: [],
    };

    const prepared = preparePrintArchive(bundle);
    expect(prepared.placeBands).toHaveLength(8);
    // big_reg_8 (weight 130,002, 130,001 lats/lngs/years) merged cleanly into closest band big_reg_7
    const targetBand = prepared.placeBands.find((b) => b.placeIds.has('big_reg_7'));
    expect(targetBand?.placeIds.has('big_reg_8')).toBe(true);
    expect(targetBand?.title).toBe('BIG REGION 7 & BIG REGION 8');
  });
});
