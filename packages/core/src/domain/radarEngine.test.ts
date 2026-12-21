import { describe, expect, it } from 'vitest';
import { compileArchive } from '../compileArchive.js';
import { parseKinloomConfig } from '../schemas/config.js';
import type { ArchiveBundle, ArchiveEvent, KinshipEdge, Person, Place } from '../schemas/entities.js';
import { RawEventSchema, RawPersonSchema } from '../schemas/entities.js';
import { computeCoPresenceForEvent } from './radarEngine.js';

const SITE_CONFIG = parseKinloomConfig({
  site: {
    title: 'Radar Index Test Archive',
    familyName: 'Alder',
    gedcomSourceName: 'RADAR_TEST',
  },
  branches: [{ id: 'main', label: 'Main Line' }],
  lineageSections: [{ id: 'ancestors', title: 'Ancestors', lineageGroups: ['ancestor'] }],
});

function buildFixture(options?: {
  extraPeople?: ReturnType<typeof RawPersonSchema.parse>[];
  extraEvents?: ReturnType<typeof RawEventSchema.parse>[];
  kinship?: KinshipEdge[];
}): {
  bundle: ArchiveBundle;
  peopleById: Map<string, Person>;
  placesById: Map<string, Place>;
} {
  const places: Place[] = [
    {
      id: 'pl_country',
      slug: 'usa',
      name: 'United States',
      full_name: 'United States',
      place_type: 'country',
      parent_id: null,
      lat: 39.8,
      lng: -98.5,
    },
    {
      id: 'pl_state',
      slug: 'michigan',
      name: 'Michigan',
      full_name: 'Michigan, United States',
      place_type: 'state',
      parent_id: 'pl_country',
      lat: 43.3,
      lng: -84.5,
    },
    {
      id: 'pl_county',
      slug: 'ottawa-county',
      name: 'Ottawa County',
      full_name: 'Ottawa County, Michigan, United States',
      place_type: 'county',
      parent_id: 'pl_state',
      lat: 42.95,
      lng: -85.99,
    },
    {
      id: 'pl_town_a',
      slug: 'town-a',
      name: 'Town A',
      full_name: 'Town A, Ottawa County, Michigan, United States',
      place_type: 'town',
      parent_id: 'pl_county',
      lat: 42.87,
      lng: -85.86,
    },
    {
      id: 'pl_town_near',
      slug: 'town-near',
      name: 'Town Near',
      full_name: 'Town Near, Ottawa County, Michigan, United States',
      place_type: 'town',
      parent_id: 'pl_county',
      // ~5 miles from Town A (within 15-mile threshold)
      lat: 42.92,
      lng: -85.79,
    },
    {
      id: 'pl_town_same_county_far',
      slug: 'town-county-far',
      name: 'Town County Far',
      full_name: 'Town County Far, Ottawa County, Michigan, United States',
      place_type: 'town',
      parent_id: 'pl_county',
      // > 15 miles from Town A, but shares county ancestor & parent_id
      lat: 43.25,
      lng: -86.25,
    },
    {
      id: 'pl_distant',
      slug: 'distant-city',
      name: 'Distant City',
      full_name: 'Distant City, United States',
      place_type: 'town',
      parent_id: 'pl_country',
      lat: 34.05,
      lng: -118.24,
    },
  ];

  const basePeople = [
    RawPersonSchema.parse({
      id: 'per_focus',
      slug: 'focus-alder',
      full_name: 'Focus Alder',
      given_name: 'Focus',
      surname: 'Alder',
      is_living: false,
      birth_edtf: '1850',
      death_edtf: '1920',
    }),
    RawPersonSchema.parse({
      id: 'per_spouse',
      slug: 'spouse-alder',
      full_name: 'Spouse Alder',
      given_name: 'Spouse',
      surname: 'Alder',
      is_living: false,
      birth_edtf: '1852',
      death_edtf: '1925',
    }),
    RawPersonSchema.parse({
      id: 'per_parent_1',
      slug: 'parent-one',
      full_name: 'Parent One Alder',
      given_name: 'Parent One',
      surname: 'Alder',
      is_living: false,
      birth_edtf: '1825',
      death_edtf: '1895',
    }),
    RawPersonSchema.parse({
      id: 'per_parent_2',
      slug: 'parent-two',
      full_name: 'Parent Two Alder',
      given_name: 'Parent Two',
      surname: 'Alder',
      is_living: false,
      birth_edtf: '1827',
      death_edtf: '1898',
    }),
    RawPersonSchema.parse({
      id: 'per_child',
      slug: 'child-alder',
      full_name: 'Child Alder',
      given_name: 'Child',
      surname: 'Alder',
      is_living: false,
      birth_edtf: '1878',
      death_edtf: '1950',
    }),
    RawPersonSchema.parse({
      id: 'per_sibling',
      slug: 'sibling-alder',
      full_name: 'Sibling Alder',
      given_name: 'Sibling',
      surname: 'Alder',
      is_living: false,
      birth_edtf: '1854',
      death_edtf: '1928',
    }),
    RawPersonSchema.parse({
      id: 'per_relative',
      slug: 'relative-alder',
      full_name: 'Relative Alder',
      given_name: 'Relative',
      surname: 'Alder',
      is_living: false,
      birth_edtf: '1848',
      death_edtf: '1918',
    }),
  ];

  const baseEvents = [
    RawEventSchema.parse({
      id: 'evt_focus_1880',
      title: 'Focus 1880 Census',
      scope: 'family',
      event_kind: 'residence_anchor',
      edtf_date: '1880-06-01',
      place_id: 'pl_town_a',
      summary: 'Focus census.',
      participants: [
        { person_id: 'per_focus', role: 'head' },
        { person_id: 'per_spouse', role: 'spouse' },
      ],
      sources: [],
    }),
    RawEventSchema.parse({
      id: 'evt_near_exact',
      title: 'Nearby Exact Event',
      scope: 'personal',
      event_kind: 'point_event',
      edtf_date: '1880-06-01',
      place_id: 'pl_town_near',
      summary: 'Nearby exact overlap.',
      participants: [{ person_id: 'per_sibling', role: 'subject' }],
      sources: [],
    }),
    RawEventSchema.parse({
      id: 'evt_county_inferred',
      title: 'Same County Within 180 Days',
      scope: 'family',
      event_kind: 'point_event',
      edtf_date: '1880-09-15',
      place_id: 'pl_town_same_county_far',
      summary: 'Same county inferred overlap.',
      participants: [{ person_id: 'per_relative', role: 'witness' }],
      sources: [],
    }),
    // Residence anchors to generate a residence span covering 1880 for per_child
    RawEventSchema.parse({
      id: 'evt_child_res_1',
      title: 'Child Residence 1879',
      scope: 'family',
      event_kind: 'residence_anchor',
      edtf_date: '1879-01-01',
      place_id: 'pl_town_a',
      summary: 'Child residence start.',
      participants: [{ person_id: 'per_child', role: 'household' }],
      sources: [],
    }),
    RawEventSchema.parse({
      id: 'evt_child_res_2',
      title: 'Child Residence 1882',
      scope: 'family',
      event_kind: 'residence_anchor',
      edtf_date: '1882-01-01',
      place_id: 'pl_town_a',
      summary: 'Child residence end.',
      participants: [{ person_id: 'per_child', role: 'household' }],
      sources: [],
    }),
    // Local & macro context events
    RawEventSchema.parse({
      id: 'evt_local_1880',
      title: 'Ottawa County Fair',
      scope: 'local',
      event_kind: 'context_span',
      edtf_date: '1880-08-01',
      place_id: 'pl_county',
      severity_rank: 3,
      summary: 'Local context.',
      participants: [],
      sources: [],
    }),
    RawEventSchema.parse({
      id: 'evt_macro_1880',
      title: 'National Event 1880',
      scope: 'national',
      event_kind: 'context_span',
      edtf_date: '1880-06-01',
      place_id: 'pl_country',
      severity_rank: 4,
      summary: 'Macro context.',
      participants: [],
      sources: [],
    }),
  ];

  const kinship: KinshipEdge[] = options?.kinship ?? [
    { from: 'per_focus', to: 'per_spouse', relation: 'spouse' },
    { from: 'per_focus', to: 'per_child', relation: 'parent' },
    { from: 'per_focus', to: 'per_parent_1', relation: 'child' },
    { from: 'per_focus', to: 'per_parent_2', relation: 'child' },
    { from: 'per_sibling', to: 'per_parent_2', relation: 'child' },
  ];

  const { bundle } = compileArchive({
    siteConfig: SITE_CONFIG,
    people: [...basePeople, ...(options?.extraPeople ?? [])],
    events: [...baseEvents, ...(options?.extraEvents ?? [])],
    places,
    sources: [],
    kinship,
    narratives: [],
    media: [],
    mode: 'public',
  });

  return {
    bundle,
    peopleById: new Map(bundle.people.map((p) => [p.id, p])),
    placesById: new Map(bundle.places.map((p) => [p.id, p])),
  };
}

describe('radarEngine WeakMap indexing and computeCoPresenceForEvent', () => {
  it('preserves exact kinship labels, ranks, and first-match precedence on duplicate edges', () => {
    const { bundle, peopleById, placesById } = buildFixture({
      kinship: [
        // Duplicate (per_focus, per_spouse): first edge is 'spouse', second is 'parent' -> 'Spouse' must win
        { from: 'per_focus', to: 'per_spouse', relation: 'spouse' },
        { from: 'per_focus', to: 'per_spouse', relation: 'parent' },
        // Duplicate (per_focus, per_child): first edge is 'parent', second is 'child' -> 'Child' must win
        { from: 'per_focus', to: 'per_child', relation: 'parent' },
        { from: 'per_focus', to: 'per_child', relation: 'child' },
        { from: 'per_focus', to: 'per_parent_1', relation: 'child' },
        { from: 'per_focus', to: 'per_parent_2', relation: 'child' },
        { from: 'per_sibling', to: 'per_parent_2', relation: 'child' },
      ],
    });

    const activeEvent = bundle.events.find((e) => e.id === 'evt_focus_1880')!;
    const allRelativesEvent: ArchiveEvent = {
      ...activeEvent,
      participants: [
        { person_id: 'per_focus', role: 'head' },
        { person_id: 'per_spouse', role: 'spouse' },
        { person_id: 'per_child', role: 'household' },
        { person_id: 'per_parent_1', role: 'household' },
        { person_id: 'per_sibling', role: 'household' },
        { person_id: 'per_relative', role: 'witness' },
      ],
    };

    const fromFocus = new Map(
      computeCoPresenceForEvent(bundle, allRelativesEvent, 'per_focus', peopleById, placesById).map((c) => [
        c.person.id,
        { label: c.kinshipLabel, rank: c.kinshipRank },
      ])
    );
    const fromSibling = new Map(
      computeCoPresenceForEvent(bundle, allRelativesEvent, 'per_sibling', peopleById, placesById).map((c) => [
        c.person.id,
        { label: c.kinshipLabel, rank: c.kinshipRank },
      ])
    );

    expect(fromFocus.get('per_spouse')).toEqual({ label: 'Spouse', rank: 1 });
    expect(fromFocus.get('per_child')).toEqual({ label: 'Child', rank: 1 });
    expect(fromFocus.get('per_parent_1')).toEqual({ label: 'Parent', rank: 1 });
    expect(fromFocus.get('per_sibling')).toEqual({ label: 'Sibling', rank: 2 });
    expect(fromSibling.get('per_focus')).toEqual({ label: 'Sibling', rank: 2 });
    expect(fromFocus.get('per_relative')).toEqual({ label: 'Relative', rank: 3 });
  });

  it('computes all co-present relatives across active event, residence spans, nearby places, and shared county', () => {
    const extraPeople = Array.from({ length: 10 }, (_, idx) =>
      RawPersonSchema.parse({
        id: `per_extra_${idx}`,
        slug: `extra-${idx}`,
        full_name: `Extra ${idx} Alder`,
        given_name: `Extra ${idx}`,
        surname: 'Alder',
        is_living: false,
        birth_edtf: '1855',
        death_edtf: '1920',
      })
    );
    const extraEvents = extraPeople.map((p, idx) =>
      RawEventSchema.parse({
        id: `evt_extra_${idx}`,
        title: `Extra Event ${idx}`,
        scope: 'personal',
        event_kind: 'point_event',
        edtf_date: '1880-06-01',
        place_id: 'pl_town_near',
        summary: 'Extra overlap.',
        participants: [{ person_id: p.id, role: 'subject' }],
        sources: [],
      })
    );

    const { bundle, peopleById, placesById } = buildFixture({ extraPeople, extraEvents });
    const activeEvent = bundle.events.find((e) => e.id === 'evt_focus_1880')!;

    const coPresence = computeCoPresenceForEvent(bundle, activeEvent, 'per_focus', peopleById, placesById);

    expect(coPresence.length).toBeGreaterThanOrEqual(13);

    // Verify spouse (activeEvent participant), child (residence span), sibling (nearby), relative (shared county)
    const byId = new Map(coPresence.map((item) => [item.person.id, item]));
    expect(byId.get('per_spouse')).toMatchObject({
      tier: 'Confirmed',
      sameHousehold: true,
      distanceMiles: 0,
      kinshipLabel: 'Spouse',
      kinshipRank: 1,
    });
    expect(byId.get('per_child')).toMatchObject({
      sameHousehold: true,
      distanceMiles: 0,
      kinshipLabel: 'Child',
      kinshipRank: 1,
    });
    expect(byId.get('per_sibling')).toMatchObject({
      tier: 'Confirmed',
      sameHousehold: false,
      kinshipLabel: 'Sibling',
      kinshipRank: 2,
    });
    expect(byId.get('per_relative')).toMatchObject({
      tier: 'Inferred',
      sameHousehold: false,
      kinshipLabel: 'Relative',
      kinshipRank: 3,
    });

    // Null / untimed activeEvent handling
    expect(computeCoPresenceForEvent(bundle, null, 'per_focus', peopleById, placesById)).toEqual([]);
    const untimedEvent: ArchiveEvent = { ...activeEvent, time_min: null, time_max: null };
    expect(computeCoPresenceForEvent(bundle, untimedEvent, 'per_focus', peopleById, placesById)).toEqual([]);
  });

  it('respects candidate dominance when same person appears in multiple events and spans', () => {
    const extraEvents = [
      // First encounter: Inferred (within 180d, not exact) and not sameHousehold
      RawEventSchema.parse({
        id: 'evt_rel_inferred',
        title: 'Relative Inferred',
        scope: 'personal',
        event_kind: 'point_event',
        edtf_date: '1880-08-01',
        place_id: 'pl_town_a',
        summary: 'Inferred.',
        participants: [{ person_id: 'per_relative', role: 'witness' }],
        sources: [],
      }),
      // Second encounter: Confirmed (exact date) but not sameHousehold -> replaces Inferred
      RawEventSchema.parse({
        id: 'evt_rel_confirmed',
        title: 'Relative Confirmed',
        scope: 'family',
        event_kind: 'point_event',
        edtf_date: '1880-06-01',
        place_id: 'pl_town_a',
        summary: 'Confirmed non-household.',
        participants: [{ person_id: 'per_relative', role: 'witness' }],
        sources: [],
      }),
      // Third encounter: Confirmed + sameHousehold -> replaces Confirmed non-household
      RawEventSchema.parse({
        id: 'evt_rel_household',
        title: 'Relative Household',
        scope: 'family',
        event_kind: 'point_event',
        edtf_date: '1880-06-01',
        place_id: 'pl_town_a',
        summary: 'Confirmed household.',
        participants: [{ person_id: 'per_relative', role: 'household' }],
        sources: [],
      }),
      // Fourth encounter: Inferred after Confirmed+sameHousehold -> must be ignored
      RawEventSchema.parse({
        id: 'evt_rel_lower_after',
        title: 'Relative Lower',
        scope: 'personal',
        event_kind: 'point_event',
        edtf_date: '1880-07-01',
        place_id: 'pl_town_a',
        summary: 'Lower tier.',
        participants: [{ person_id: 'per_relative', role: 'household' }],
        sources: [],
      }),
    ];

    const { bundle, peopleById, placesById } = buildFixture({ extraEvents });
    const activeEvent = bundle.events.find((e) => e.id === 'evt_focus_1880')!;
    const coPresence = computeCoPresenceForEvent(bundle, activeEvent, 'per_focus', peopleById, placesById);
    const rel = coPresence.find((c) => c.person.id === 'per_relative');

    expect(rel).toMatchObject({
      tier: 'Confirmed',
      sameHousehold: true,
      matchedEventId: 'evt_rel_household',
    });
  });

  it('invalidates WeakMap cache when kinship, events, residence_spans, or place_ancestors references change', () => {
    const { bundle, peopleById, placesById } = buildFixture();
    const activeEvent = bundle.events.find((e) => e.id === 'evt_focus_1880')!;
    const getKinship = (targetBundle: ArchiveBundle, personId: string) => {
      const item = computeCoPresenceForEvent(
        targetBundle,
        activeEvent,
        'per_focus',
        peopleById,
        placesById
      ).find((c) => c.person.id === personId);
      return item ? { label: item.kinshipLabel, rank: item.kinshipRank } : undefined;
    };

    // Prime cache on bundle
    expect(getKinship(bundle, 'per_relative')).toEqual({ label: 'Relative', rank: 3 });

    // Shallow clone with updated kinship array reference
    const updatedKinshipBundle: ArchiveBundle = {
      ...bundle,
      kinship: [...bundle.kinship, { from: 'per_focus', to: 'per_relative', relation: 'spouse' }],
    };
    expect(getKinship(updatedKinshipBundle, 'per_relative')).toEqual({
      label: 'Spouse',
      rank: 1,
    });

    // Mutate property reference on the SAME bundle object (in-memory replacement)
    const mutableBundle: ArchiveBundle = { ...bundle };
    expect(getKinship(mutableBundle, 'per_relative')).toEqual({
      label: 'Relative',
      rank: 3,
    });
    mutableBundle.kinship = [
      ...mutableBundle.kinship,
      { from: 'per_focus', to: 'per_relative', relation: 'parent' },
    ];
    expect(getKinship(mutableBundle, 'per_relative')).toEqual({
      label: 'Child',
      rank: 1,
    });

    // Replace events reference on same bundle object -> new personal event participant appears
    expect(
      computeCoPresenceForEvent(mutableBundle, activeEvent, 'per_focus', peopleById, placesById).some(
        (c) => c.person.id === 'per_parent_2'
      )
    ).toBe(false);
    const newPersonalEvent: ArchiveEvent = {
      ...activeEvent,
      id: 'evt_personal_added',
      scope: 'personal',
      participants: [{ person_id: 'per_parent_2', role: 'subject' }],
    };
    mutableBundle.events = [...mutableBundle.events, newPersonalEvent];
    const coAfterEvents = computeCoPresenceForEvent(
      mutableBundle,
      activeEvent,
      'per_focus',
      peopleById,
      placesById
    );
    expect(coAfterEvents.some((c) => c.person.id === 'per_parent_2')).toBe(true);

    // Replace residence_spans reference -> removing spans removes per_child co-presence
    mutableBundle.residence_spans = [];
    const coAfterSpans = computeCoPresenceForEvent(
      mutableBundle,
      activeEvent,
      'per_focus',
      peopleById,
      placesById
    );
    expect(coAfterSpans.some((c) => c.person.id === 'per_child')).toBe(false);

    // Replace place_ancestors reference -> invalidates cached ancestor sets
    mutableBundle.place_ancestors = { ...mutableBundle.place_ancestors, pl_distant: ['pl_county'] };
    const extraSpanBundle: ArchiveBundle = {
      ...mutableBundle,
      residence_spans: [
        {
          id: 'span_dist',
          person_id: 'per_parent_1',
          place_id: 'pl_distant',
          time_min: activeEvent.time_min!,
          time_max: activeEvent.time_max!,
          start_year: 1880,
          end_year: 1880,
          confidence_tier: 'Confirmed',
          from_event_id: 'evt_focus_1880',
          to_event_id: 'evt_focus_1880',
        },
      ],
    };
    const coWithSharedCountySpan = computeCoPresenceForEvent(
      extraSpanBundle,
      activeEvent,
      'per_focus',
      peopleById,
      placesById
    );
    expect(coWithSharedCountySpan.some((c) => c.person.id === 'per_parent_1')).toBe(true);
  });

  it('does not perform repeated linear scans of bundle.kinship during multi-event radar evaluation', () => {
    const extraPeople = Array.from({ length: 20 }, (_, idx) =>
      RawPersonSchema.parse({
        id: `per_scan_${idx}`,
        slug: `scan-${idx}`,
        full_name: `Scan ${idx} Alder`,
        given_name: `Scan ${idx}`,
        surname: 'Alder',
        is_living: false,
        birth_edtf: '1850',
        death_edtf: '1920',
      })
    );
    const extraEvents = Array.from({ length: 6 }, (_, idx) =>
      RawEventSchema.parse({
        id: `evt_scan_focus_${idx}`,
        title: `Focus Event ${idx}`,
        scope: 'family',
        event_kind: 'point_event',
        edtf_date: `1880-06-0${idx + 1}`,
        place_id: 'pl_town_a',
        summary: 'Focus scan event.',
        participants: [
          { person_id: 'per_focus', role: 'head' },
          ...extraPeople.map((p) => ({ person_id: p.id, role: 'household' })),
        ],
        sources: [],
      })
    );
    const extraKinship: KinshipEdge[] = extraPeople.map((p) => ({
      from: p.id,
      to: 'per_parent_1',
      relation: 'child',
    }));

    const { bundle, peopleById, placesById } = buildFixture({
      extraPeople,
      extraEvents,
      kinship: [
        { from: 'per_focus', to: 'per_spouse', relation: 'spouse' },
        { from: 'per_focus', to: 'per_parent_1', relation: 'child' },
        ...extraKinship,
      ],
    });

    let linearMethodCalls = 0;
    let elementReads = 0;
    const proxiedKinship = new Proxy(bundle.kinship, {
      get(target, prop, receiver) {
        if (prop === 'find' || prop === 'filter' || prop === 'some') {
          linearMethodCalls += 1;
        }
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          elementReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const instrumentedBundle: ArchiveBundle = { ...bundle, kinship: proxiedKinship };
    const focusEvents = instrumentedBundle.events.filter((e) => e.id.startsWith('evt_scan_focus_'));
    expect(focusEvents).toHaveLength(6);

    for (const ev of focusEvents) {
      const items = computeCoPresenceForEvent(instrumentedBundle, ev, 'per_focus', peopleById, placesById);
      expect(items.length).toBeGreaterThanOrEqual(20);
    }

    // Must never fall back to find/filter/some linear scans and must only iterate kinship once to build index
    expect(linearMethodCalls).toBe(0);
    expect(elementReads).toBe(bundle.kinship.length);
  });

  it('invalidates the WeakMap radar index if kinship or events arrays are mutated in place via push', () => {
    const { bundle, peopleById, placesById } = buildFixture({ kinship: [] });
    const activeEvent = bundle.events.find((e) => e.id === 'evt_focus_1880')!;
    const beforeSpouse = computeCoPresenceForEvent(
      bundle,
      activeEvent,
      'per_focus',
      peopleById,
      placesById
    ).find((item) => item.person.id === 'per_spouse');
    expect(beforeSpouse).toMatchObject({ kinshipLabel: 'Relative', kinshipRank: 3 });

    // In-place push on bundle.kinship invalidates the WeakMap entry via kinshipLength
    bundle.kinship.push({ from: 'per_focus', to: 'per_spouse', relation: 'spouse' });
    const afterSpouse = computeCoPresenceForEvent(
      bundle,
      activeEvent,
      'per_focus',
      peopleById,
      placesById
    ).find((item) => item.person.id === 'per_spouse');
    expect(afterSpouse).toMatchObject({ kinshipLabel: 'Spouse', kinshipRank: 1 });

    // In-place push on bundle.events invalidates the WeakMap entry via eventsLength
    const beforeCo = computeCoPresenceForEvent(bundle, activeEvent, 'per_focus', peopleById, placesById);
    expect(beforeCo.some((item) => item.person.id === 'per_parent_1')).toBe(false);
    bundle.events.push({
      ...activeEvent,
      id: 'evt_pushed_1880',
      participants: [{ person_id: 'per_parent_1', role: 'guest' }],
    });
    const afterCo = computeCoPresenceForEvent(bundle, activeEvent, 'per_focus', peopleById, placesById);
    expect(afterCo.length).toBeGreaterThan(beforeCo.length);
    expect(afterCo.some((item) => item.person.id === 'per_parent_1')).toBe(true);
  });
});
