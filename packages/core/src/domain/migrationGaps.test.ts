import { describe, expect, it } from 'vitest';
import type {
  ArchiveBundle,
  ArchiveEvent,
  KinshipEdge,
  Person,
  Place,
  ResidenceSpan,
} from '../schemas/entities.js';
import {
  DEFAULT_MIGRATION_GAP_MIN_KM,
  detectMigrationGaps,
  haversineKm,
  isMilitaryOrWartimePostingEvent,
} from './migrationGaps.js';

const PLACE_DUBLIN: Place = {
  id: 'plc_dublin',
  slug: 'dublin-ireland',
  name: 'Dublin',
  full_name: 'Dublin, Ireland',
  place_type: 'town',
  parent_id: 'plc_ireland',
  lat: 53.3498,
  lng: -6.2603,
};

const PLACE_BOSTON: Place = {
  id: 'plc_boston',
  slug: 'boston-ma',
  name: 'Boston',
  full_name: 'Boston, Massachusetts',
  place_type: 'town',
  parent_id: 'plc_ma',
  lat: 42.3601,
  lng: -71.0589,
};

const PLACE_CAMBRIDGE: Place = {
  id: 'plc_cambridge',
  slug: 'cambridge-ma',
  name: 'Cambridge',
  full_name: 'Cambridge, Massachusetts',
  place_type: 'town',
  parent_id: 'plc_ma',
  lat: 42.3736,
  lng: -71.1097,
};

const PLACE_MA: Place = {
  id: 'plc_ma',
  slug: 'massachusetts',
  name: 'Massachusetts',
  full_name: 'Massachusetts, USA',
  place_type: 'state',
  parent_id: null,
  lat: 42.4072,
  lng: -71.3824,
};

const PLACE_CHICAGO: Place = {
  id: 'plc_chicago',
  slug: 'chicago-il',
  name: 'Chicago',
  full_name: 'Chicago, Illinois',
  place_type: 'town',
  parent_id: null,
  lat: 41.8781,
  lng: -87.6298,
};

const PLACE_VERDUN: Place = {
  id: 'plc_verdun',
  slug: 'verdun-france',
  name: 'Verdun',
  full_name: 'Verdun, France',
  place_type: 'town',
  parent_id: null,
  lat: 49.1599,
  lng: 5.3844,
};

function makePerson(id: string, fullName: string, overrides: Partial<Person> = {}): Person {
  const [given = fullName, surname = ''] = fullName.split(' ');
  return {
    id,
    slug: id.replaceAll('_', '-'),
    full_name: fullName,
    given_name: given,
    surname,
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '',
    death_edtf: '',
    portrait_url: null,
    birth_year: null,
    death_year: null,
    event_count: 1,
    media_count: 0,
    primary_place_id: null,
    ...overrides,
  };
}

function makeEvent(
  id: string,
  title: string,
  year: number | null,
  placeId: string | null,
  participants: { person_id: string; role: string }[],
  overrides: Partial<ArchiveEvent> = {}
): ArchiveEvent {
  return {
    id,
    title,
    scope: 'personal',
    event_kind: 'point_event',
    category: null,
    edtf_date: year !== null ? String(year) : '',
    display_date: year !== null ? String(year) : 'Undated',
    year,
    time_min: year !== null ? year * 365 : null,
    time_max: year !== null ? year * 365 + 364 : null,
    place_id: placeId,
    summary: '',
    participants,
    sources: [],
    ...overrides,
  };
}

function makeBundle(params: {
  people: Person[];
  events: ArchiveEvent[];
  places?: Place[];
  kinship?: KinshipEdge[];
  residence_spans?: ResidenceSpan[];
  place_ancestors?: Record<string, string[]>;
}): ArchiveBundle {
  return {
    meta: {
      build_mode: 'public',
      generated_at: '2026-01-01T00:00:00.000Z',
      counts: {
        people: params.people.length,
        living_redacted: params.people.filter((p) => p.is_living).length,
        events: params.events.length,
        residence_spans: params.residence_spans?.length ?? 0,
        places: params.places?.length ?? 0,
        sources: 0,
      },
    },
    people: params.people,
    events: params.events,
    residence_spans: params.residence_spans ?? [],
    places: params.places ?? [
      PLACE_DUBLIN,
      PLACE_BOSTON,
      PLACE_CAMBRIDGE,
      PLACE_MA,
      PLACE_CHICAGO,
      PLACE_VERDUN,
    ],
    place_ancestors: params.place_ancestors ?? {
      plc_boston: ['plc_ma'],
      plc_cambridge: ['plc_ma'],
    },
    kinship: params.kinship ?? [],
    sources: [],
  };
}

describe('detectMigrationGaps', () => {
  it('detects intra-life jumps > 50 km, skips military postings, short hops, place refinements, and documented moves', () => {
    expect(DEFAULT_MIGRATION_GAP_MIN_KM).toBe(50);
    expect(
      haversineKm(PLACE_BOSTON.lat, PLACE_BOSTON.lng, PLACE_CAMBRIDGE.lat, PLACE_CAMBRIDGE.lng)
    ).toBeLessThan(10);
    expect(
      haversineKm(PLACE_BOSTON.lat, PLACE_BOSTON.lng, PLACE_CHICAGO.lat, PLACE_CHICAGO.lng)
    ).toBeGreaterThan(1300);

    const sidney = makePerson('per_sidney', 'Sidney Jones', { birth_year: 1870, death_year: 1940 });
    const alex = makePerson('per_alex', 'Alex Garcia', { birth_year: 1875, death_year: 1950 });

    const events: ArchiveEvent[] = [
      // Sidney: Dublin (1870 birth) -> Boston (1895 marriage) -> Cambridge (1896 residence, <50km)
      // -> Massachusetts (1900 census, ancestor hierarchy) -> Verdun (1918 WWI posting, skipped!) -> Chicago (1940 death)
      makeEvent(
        'evt_s_birth',
        'Birth of Sidney Jones',
        1870,
        'plc_dublin',
        [{ person_id: 'per_sidney', role: 'subject' }],
        { category: 'birth' }
      ),
      makeEvent(
        'evt_s_marr',
        'Marriage of Sidney Jones',
        1895,
        'plc_boston',
        [{ person_id: 'per_sidney', role: 'spouse' }],
        { category: 'marriage' }
      ),
      makeEvent(
        'evt_s_res',
        'Cambridge residence',
        1896,
        'plc_cambridge',
        [{ person_id: 'per_sidney', role: 'resident' }],
        { event_kind: 'residence_anchor' }
      ),
      makeEvent(
        'evt_s_state',
        '1900 Census',
        1900,
        'plc_ma',
        [{ person_id: 'per_sidney', role: 'subject' }],
        { category: 'census' }
      ),
      makeEvent(
        'evt_s_wwi',
        'Stationed near Verdun during WWI',
        1918,
        'plc_verdun',
        [{ person_id: 'per_sidney', role: 'soldier' }],
        { category: 'military' }
      ),
      makeEvent(
        'evt_s_death',
        'Death of Sidney Jones',
        1940,
        'plc_chicago',
        [{ person_id: 'per_sidney', role: 'subject' }],
        { category: 'death' }
      ),

      // Alex: Dublin (1875) -> documented immigration (1892, no place_id) -> Boston (1895) -> documented relocation to Chicago (1910)
      makeEvent('evt_a_birth', 'Birth of Alex Garcia', 1875, 'plc_dublin', [
        { person_id: 'per_alex', role: 'subject' },
      ]),
      makeEvent(
        'evt_a_immig',
        'Passenger list arrival',
        1892,
        null,
        [{ person_id: 'per_alex', role: 'passenger' }],
        { category: 'immigration' }
      ),
      makeEvent('evt_a_res', 'Lived in Boston', 1895, 'plc_boston', [
        { person_id: 'per_alex', role: 'resident' },
      ]),
      makeEvent('evt_a_move', 'Relocated to Chicago', 1910, 'plc_chicago', [
        { person_id: 'per_alex', role: 'subject' },
      ]),
      // Global context event is ignored
      makeEvent(
        'evt_ctx',
        'Historical event',
        1905,
        'plc_chicago',
        [{ person_id: 'per_sidney', role: 'observer' }],
        { scope: 'national' }
      ),
    ];

    const gaps = detectMigrationGaps(makeBundle({ people: [sidney, alex], events }));

    expect(gaps).toHaveLength(2);
    expect(gaps[0]).toMatchObject({
      kind: 'intra_life',
      personId: 'per_sidney',
      fromPlace: PLACE_DUBLIN,
      toPlace: PLACE_BOSTON,
      fromYear: 1870,
      toYear: 1895,
      windowLabel: 'between 1870 (birth) and 1895 (marriage)',
      epistemicStatus: 'inferred',
    });
    expect(gaps[1]).toMatchObject({
      kind: 'intra_life',
      personId: 'per_sidney',
      fromPlace: PLACE_MA,
      toPlace: PLACE_CHICAGO,
      fromYear: 1900,
      toYear: 1940,
      windowLabel: 'between 1900 (census) and 1940 (death)',
      epistemicStatus: 'inferred',
    });
  });

  it('detects generational parent->child birthplace jumps with bounded windows and skips living people fail-closed', () => {
    const parent = makePerson('per_parent', 'Zhang Wei', { birth_year: 1870, death_year: 1935 });
    const child = makePerson('per_child', 'Zhang Ming', { birth_year: 1903, death_year: 1978 });
    const livingParent = makePerson('per_liv_p', 'Alex Garcia', { is_living: true, birth_year: 1965 });
    const livingChild = makePerson('per_liv_c', 'Jordan Garcia', { is_living: true, birth_year: 1995 });
    const parentWithResidence = makePerson('per_p_res', 'Morgan Lee', { birth_year: 1872, death_year: 1940 });
    const childOfRes = makePerson('per_c_res', 'Taylor Lee', { birth_year: 1904, death_year: 1980 });

    const events: ArchiveEvent[] = [
      makeEvent('evt_p_marr', 'Wedding in Boston', 1898, 'plc_boston', [
        { person_id: 'per_parent', role: 'spouse' },
      ]),
      makeEvent(
        'evt_c_birth',
        'Birth of Zhang Ming',
        1903,
        'plc_chicago',
        [{ person_id: 'per_child', role: 'child' }],
        { category: 'birth' }
      ),
      // Living family jump must never be emitted
      makeEvent('evt_lp_birth', 'Birth of Alex Garcia', 1965, 'plc_boston', [
        { person_id: 'per_liv_p', role: 'subject' },
      ]),
      makeEvent('evt_lc_birth', 'Birth of Jordan Garcia', 1995, 'plc_chicago', [
        { person_id: 'per_liv_c', role: 'subject' },
      ]),
      // Parent with existing residence span in Chicago must not trigger generational gap
      makeEvent('evt_pr_birth', 'Birth of Morgan Lee', 1872, 'plc_boston', [
        { person_id: 'per_p_res', role: 'subject' },
      ]),
      makeEvent('evt_cr_birth', 'Birth of Taylor Lee', 1904, 'plc_chicago', [
        { person_id: 'per_c_res', role: 'subject' },
      ]),
    ];

    const kinship: KinshipEdge[] = [
      { from: 'per_parent', to: 'per_child', relation: 'parent' },
      { from: 'per_child', to: 'per_parent', relation: 'child' },
      { from: 'per_liv_p', to: 'per_liv_c', relation: 'parent' },
      { from: 'per_parent', to: 'per_liv_c', relation: 'parent' },
      { from: 'per_p_res', to: 'per_c_res', relation: 'parent' },
    ];

    const residenceSpans: ResidenceSpan[] = [
      {
        id: 'span_1',
        person_id: 'per_p_res',
        place_id: 'plc_chicago',
        time_min: 1900 * 365,
        time_max: 1910 * 365,
        start_year: 1900,
        end_year: 1910,
        confidence_tier: 'Confirmed',
        from_event_id: 'evt_pr_birth',
        to_event_id: 'evt_cr_birth',
      },
    ];

    const bundle = makeBundle({
      people: [parent, child, livingParent, livingChild, parentWithResidence, childOfRes],
      events,
      kinship,
      residence_spans: residenceSpans,
    });

    const gaps = detectMigrationGaps(bundle);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({
      kind: 'generational',
      personId: 'per_parent',
      relatedPersonId: 'per_child',
      relatedPersonName: 'Zhang Ming',
      fromPlace: PLACE_BOSTON,
      toPlace: PLACE_CHICAGO,
      fromYear: 1898,
      toYear: 1903,
      windowLabel: 'between 1898 (marriage) and 1903 (child born)',
      epistemicStatus: 'inferred',
    });

    // Filtering options
    expect(detectMigrationGaps(bundle, { personId: 'per_parent' })).toHaveLength(1);
    expect(detectMigrationGaps(bundle, { personId: 'per_other' })).toHaveLength(0);
    expect(detectMigrationGaps(bundle, { includeGenerational: false })).toHaveLength(0);
    expect(detectMigrationGaps(bundle, { includeIntraLife: false })).toHaveLength(1);
  });

  it('formats same-year, open-bounded, undated, and diverse anchor labels cleanly', () => {
    expect(
      isMilitaryOrWartimePostingEvent({
        category: 'birth',
        title: 'Born at Fort Army Barracks',
        summary: '',
      })
    ).toBe(false);
    expect(
      isMilitaryOrWartimePostingEvent({
        category: null,
        title: 'Enlisted in infantry regiment',
        summary: '',
      })
    ).toBe(true);

    const pSame = makePerson('per_same', 'Riley Kim', { birth_year: 1900 });
    const pUndatedChild = makePerson('per_uc', 'Casey Kim');
    const pAfter = makePerson('per_after', 'Jordan Patel', { birth_year: 1880 });
    const cAfter = makePerson('per_ca', 'Taylor Patel');
    const pBefore = makePerson('per_before', 'Morgan Patel');
    const cBefore = makePerson('per_cb', 'Alex Patel', { birth_year: 1912 });
    const pUndated = makePerson('per_undated', 'Sidney Patel');
    const cUndated = makePerson('per_cu', 'Zhang Patel');

    const events: ArchiveEvent[] = [
      // Same-year burial vs death/record labels
      makeEvent('e1', 'Died in Boston', 1930, 'plc_boston', [{ person_id: 'per_same', role: 'subject' }], {
        time_min: 1930 * 365 + 10,
      }),
      makeEvent(
        'e2',
        'Buried in Chicago',
        1930,
        'plc_chicago',
        [{ person_id: 'per_same', role: 'subject' }],
        {
          category: 'burial',
          time_min: 1930 * 365 + 15,
        }
      ),
      makeEvent('e3', 'Noted in Dublin', 1935, 'plc_dublin', [{ person_id: 'per_same', role: 'subject' }], {
        category: 'residence',
        time_min: null,
      }),
      makeEvent('e4', 'Other milestone in Boston', 1938, 'plc_boston', [
        { person_id: 'per_same', role: 'subject' },
      ]),

      // After-only window (parent dated, child birth undated)
      makeEvent('e5', 'Born in Boston', 1880, 'plc_boston', [{ person_id: 'per_after', role: 'subject' }]),
      makeEvent('e6', 'Birth of Taylor Patel', null, 'plc_chicago', [
        { person_id: 'per_ca', role: 'subject' },
      ]),

      // Undated-only window (both parent and child birth undated)
      makeEvent('e7', 'Birth of Morgan Patel', null, 'plc_boston', [
        { person_id: 'per_before', role: 'subject' },
      ]),
      makeEvent('e8', 'Birth of Alex Patel', null, 'plc_chicago', [{ person_id: 'per_cb', role: 'subject' }]),

      // Before-only window via child birth_year fallback when parent anchor has null year
      makeEvent('e9', 'Birth of Casey Kim', null, 'plc_chicago', [{ person_id: 'per_uc', role: 'subject' }]),

      // Undated-only window when both parent and child birth have null year
      makeEvent('e10', 'Birth of Sidney Patel', null, 'plc_boston', [
        { person_id: 'per_undated', role: 'subject' },
      ]),
      makeEvent('e11', 'Birth of Zhang Patel', null, 'plc_chicago', [
        { person_id: 'per_cu', role: 'subject' },
      ]),
    ];

    const gaps = detectMigrationGaps(
      makeBundle({
        people: [pSame, pUndatedChild, pAfter, cAfter, pBefore, cBefore, pUndated, cUndated],
        events,
        kinship: [
          { from: 'per_after', to: 'per_ca', relation: 'parent' },
          { from: 'per_before', to: 'per_cb', relation: 'parent' },
          { from: 'per_undated', to: 'per_cu', relation: 'parent' },
        ],
      })
    );

    const labels = gaps.map((g) => g.windowLabel);
    expect(labels).toContain('in 1930 (death to burial)');
    expect(labels).toContain('between 1930 (burial) and 1935 (residence)');
    expect(labels).toContain('between 1935 (residence) and 1938 (record)');
    expect(labels).toContain('after 1880 (birth)');
    expect(labels).toContain('before 1912 (child born)');
    expect(labels).toContain('undated (birth to child born)');
  });

  it('handles generational suppressions, title-inferred labels, undated non-birth events, and unknown places cleanly', () => {
    const pWithEventAtChild = makePerson('per_pa', 'Alex Garcia', { birth_year: 1870 });
    const cWithParentAtPlace = makePerson('per_ca2', 'Taylor Garcia', { birth_year: 1900 });
    const pNoAnchors = makePerson('per_p_empty', 'Morgan Lee', { birth_year: 1870 });
    const cNoBirth = makePerson('per_c_nobirth', 'Jordan Lee', { birth_year: 1900 });
    const pPostBirthOnly = makePerson('per_p_late', 'Casey Rivera', { birth_year: 1875 });
    const cBeforeParentEvent = makePerson('per_c_early', 'Riley Rivera', { birth_year: 1900 });
    const pMigrated = makePerson('per_p_mig', 'Sidney Brown', { birth_year: 1870 });
    const cAfterMig = makePerson('per_c_mig', 'Zhang Brown', { birth_year: 1905 });
    const pIntraDup = makePerson('per_p_dup', 'Alex Patel', { birth_year: 1870 });
    const cIntraDup = makePerson('per_c_dup', 'Morgan Patel', { birth_year: 1905 });

    const events: ArchiveEvent[] = [
      // Title-inferred census and residence labels + unknown place + undated non-birth event
      makeEvent('e_unknown_place', 'Census in Unknown', 1890, 'plc_missing', [
        { person_id: 'per_pa', role: 'subject' },
      ]),
      makeEvent('e_undated_nonbirth', 'Undated church note', null, 'plc_boston', [
        { person_id: 'per_pa', role: 'subject' },
      ]),
      makeEvent('e_pa_census', '1895 Census entry', 1895, 'plc_boston', [
        { person_id: 'per_pa', role: 'subject' },
      ]),
      makeEvent('e_pa_cambridge', 'Lived in Cambridge', 1899, 'plc_cambridge', [
        { person_id: 'per_pa', role: 'subject' },
      ]),
      makeEvent('e_ca2_other', 'School attendance', 1906, 'plc_boston', [
        { person_id: 'per_ca2', role: 'student' },
      ]),
      makeEvent('e_ca2_birth', 'Birth of Taylor Garcia', 1900, 'plc_boston', [
        { person_id: 'per_ca2', role: 'child' },
      ]),

      // Child with no birth event at all
      makeEvent('e_cnobirth_ev', 'Census record', 1910, 'plc_chicago', [
        { person_id: 'per_c_nobirth', role: 'subject' },
      ]),

      // Parent whose only dated event is AFTER child birth -> no prior anchor
      makeEvent('e_plate_ev', 'Death of Casey Rivera', 1930, 'plc_boston', [
        { person_id: 'per_p_late', role: 'subject' },
      ]),
      makeEvent('e_cearly_birth', 'Birth of Riley Rivera', 1900, 'plc_chicago', [
        { person_id: 'per_c_early', role: 'child' },
      ]),

      // Parent who has a documented migration event between parent anchor and child birth
      makeEvent('e_pmig_birth', 'Birth of Sidney Brown', 1870, 'plc_boston', [
        { person_id: 'per_p_mig', role: 'subject' },
      ]),
      makeEvent('e_pmig_move', 'Moved west', 1899, null, [{ person_id: 'per_p_mig', role: 'subject' }]),
      makeEvent('e_cmig_birth', 'Birth of Zhang Brown', 1905, 'plc_chicago', [
        { person_id: 'per_c_mig', role: 'child' },
      ]),

      // Parent with intra-life Boston->Chicago jump ALSO matching child birth in Chicago (deduplicates generational)
      makeEvent('e_pdup_1', '1890 Census', 1890, 'plc_boston', [{ person_id: 'per_p_dup', role: 'subject' }]),
      makeEvent('e_pdup_2', 'Lived in Chicago', 1910, 'plc_chicago', [
        { person_id: 'per_p_dup', role: 'subject' },
      ]),
      makeEvent('e_cdup_birth', 'Birth of Morgan Patel', 1905, 'plc_chicago', [
        { person_id: 'per_c_dup', role: 'child' },
      ]),
    ];

    const gaps = detectMigrationGaps(
      makeBundle({
        people: [
          pWithEventAtChild,
          cWithParentAtPlace,
          pNoAnchors,
          cNoBirth,
          pPostBirthOnly,
          cBeforeParentEvent,
          pMigrated,
          cAfterMig,
          pIntraDup,
          cIntraDup,
        ],
        events,
        kinship: [
          { from: 'per_pa', to: 'per_p_empty', relation: 'spouse' },
          { from: 'per_pa', to: 'per_ca2', relation: 'parent' },
          { from: 'per_p_empty', to: 'per_c_nobirth', relation: 'parent' },
          { from: 'per_p_empty', to: 'per_c_early', relation: 'parent' },
          { from: 'per_p_late', to: 'per_c_early', relation: 'parent' },
          { from: 'per_p_mig', to: 'per_c_mig', relation: 'parent' },
          { from: 'per_p_dup', to: 'per_c_dup', relation: 'parent' },
        ],
        residence_spans: [
          {
            id: 'span_missing_place',
            person_id: 'per_p_dup',
            place_id: 'plc_nonexistent',
            time_min: 1895 * 365,
            time_max: 1900 * 365,
            start_year: 1895,
            end_year: 1900,
            confidence_tier: 'Confirmed',
            from_event_id: 'e_pdup_1',
            to_event_id: 'e_pdup_2',
          },
        ],
      })
    );

    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({
      kind: 'intra_life',
      personId: 'per_p_dup',
      windowLabel: 'between 1890 (census) and 1910 (residence)',
    });
  });
});
