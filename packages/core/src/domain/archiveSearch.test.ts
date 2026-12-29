import { describe, expect, it } from 'vitest';
import type { ArchiveBundle, ArchiveEvent, Person, Place, ReadingsBundle } from '../schemas/entities.js';
import { searchArchive } from './archiveSearch.js';

function makePlace(overrides: Partial<Place> = {}): Place {
  return {
    id: 'pl_1',
    slug: 'westbrook',
    name: 'Westbrook',
    full_name: 'Westbrook, Ohio',
    place_type: 'town',
    parent_id: null,
    lat: 40.1,
    lng: -82.5,
    ...overrides,
  };
}

function makePerson(overrides: Partial<Person> = {}): Person {
  return {
    id: 'per_1',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1850',
    death_edtf: '1920',
    portrait_url: null,
    birth_year: 1850,
    death_year: 1920,
    event_count: 1,
    primary_place_id: null,
    ...overrides,
  };
}

function makeEvent(overrides: Partial<ArchiveEvent> = {}): ArchiveEvent {
  return {
    id: 'ev_1',
    title: 'Homestead Survey',
    scope: 'personal',
    event_kind: 'point_event',
    edtf_date: '1880',
    display_date: '1880',
    year: 1880,
    time_min: 1880,
    time_max: 1880,
    place_id: null,
    summary: 'Archival survey note.',
    severity_rank: 0,
    participants: [],
    sources: [],
    ...overrides,
  };
}

function makeBundle(overrides: Partial<ArchiveBundle> = {}): ArchiveBundle {
  return {
    meta: {
      build_mode: 'public',
      generated_at: '2026-12-01T00:00:00.000Z',
      counts: {
        people: 0,
        living_redacted: 0,
        events: 0,
        residence_spans: 0,
        places: 0,
        sources: 0,
      },
    },
    people: [],
    events: [],
    residence_spans: [],
    places: [],
    place_ancestors: {},
    kinship: [],
    sources: [],
    ...overrides,
  };
}

describe('archiveSearch ranking, collation, leapfrog, and Unicode parity', () => {
  it('breaks person and place ties with Intl.Collator order and preserves bundle order on equal names', () => {
    const places = [
      makePlace({ id: 'pl_z', slug: 'zurich', name: 'Zürich', full_name: 'Zürich, Switzerland' }),
      makePlace({ id: 'pl_a2', slug: 'alder-2', name: 'Alder Creek', full_name: 'Alder Creek, Ohio' }),
      makePlace({ id: 'pl_a1', slug: 'alder-1', name: 'Alder Brook', full_name: 'Alder Brook, Ohio' }),
      makePlace({ id: 'pl_e2', slug: 'elodie-2', name: 'Élodie Valley', full_name: 'Élodie Valley, France' }),
      makePlace({ id: 'pl_e1', slug: 'elodie-1', name: 'Elodie Valley', full_name: 'Elodie Valley, France' }),
    ];
    const people = [
      makePerson({ id: 'p_dup_first', slug: 'alder-first', full_name: 'Alder' }),
      makePerson({ id: 'p_e_accent', slug: 'elodie-accent', full_name: 'Élodie Alder' }),
      makePerson({ id: 'p_z', slug: 'zhang-alder', full_name: 'Zhang Alder' }),
      makePerson({ id: 'p_a', slug: 'arthur-alder', full_name: 'Arthur Alder' }),
      makePerson({ id: 'p_e_plain', slug: 'elodie-plain', full_name: 'Elodie Alder' }),
      makePerson({ id: 'p_dup_second', slug: 'alder-second', full_name: 'Alder' }),
    ];
    const bundle = makeBundle({ people, places });
    const placesById = new Map(places.map((p) => [p.id, p]));

    const collator = new Intl.Collator();
    const expectedMidPeople = ['Arthur Alder', 'Elodie Alder', 'Élodie Alder', 'Zhang Alder'].sort((a, b) =>
      collator.compare(a, b)
    );

    const alderPeople = searchArchive({ query: 'alder', bundle, placesById, limitPerKind: 6 }).filter(
      (r) => r.kind === 'person'
    );
    expect(alderPeople.map((r) => ({ id: r.id, score: r.score }))).toEqual([
      { id: 'person:p_dup_first', score: 120 },
      { id: 'person:p_dup_second', score: 120 },
      ...expectedMidPeople.map((name) => ({
        id: `person:${people.find((p) => p.full_name === name)?.id}`,
        score: 92,
      })),
    ]);

    const alderPlaces = searchArchive({ query: 'alder', bundle, placesById, limitPerKind: 2 }).filter(
      (r) => r.kind === 'place'
    );
    expect(alderPlaces.map((r) => ({ id: r.id, score: r.score }))).toEqual([
      { id: 'place:pl_a1', score: 98 },
      { id: 'place:pl_a2', score: 98 },
    ]);

    const valleyPlaces = searchArchive({ query: 'valley', bundle, placesById, limitPerKind: 2 }).filter(
      (r) => r.kind === 'place'
    );
    const expectedValley = ['Elodie Valley, France', 'Élodie Valley, France'].sort((a, b) =>
      collator.compare(a, b)
    );
    expect(valleyPlaces.map((r) => r.title)).toEqual(expectedValley);
  });

  it('handles length-changing Unicode lowercase (Turkish dotted I U+0130) across all four corpora', () => {
    const placeTr = makePlace({
      id: 'pl_tr',
      slug: 'istanbul',
      name: 'İstanbul',
      full_name: 'İstanbul, Türkiye',
    });
    const placeAfter = makePlace({
      id: 'pl_after',
      slug: 'boston',
      name: 'Boston',
      full_name: 'Boston, Massachusetts',
    });
    const personTr = makePerson({
      id: 'p_tr',
      slug: 'istanbul-resident',
      full_name: 'İstanbul Clerk',
      primary_place_id: 'pl_tr',
    });
    const personAfter = makePerson({
      id: 'p_after',
      slug: 'boston-clerk',
      full_name: 'Boston Clerk',
      primary_place_id: 'pl_after',
    });
    const eventTr = makeEvent({
      id: 'ev_tr',
      title: 'İstanbul Harbor Ledger',
      summary: 'Recorded at İstanbul port in 1880.',
      place_id: 'pl_tr',
      participants: [{ person_id: 'p_tr', role: 'principal' }],
    });
    const eventAfter = makeEvent({
      id: 'ev_after',
      title: 'Boston Harbor Ledger',
      summary: 'Recorded at Boston port in 1880.',
      place_id: 'pl_after',
      participants: [{ person_id: 'p_after', role: 'principal' }],
    });
    const readings: ReadingsBundle = {
      version: 1,
      event_page_map: {},
      documents: {
        src_tr: {
          source_id: 'src_tr',
          title: 'İstanbul Port Annals',
          author: 'Harbor Clerk',
          provenance: 'Municipal Vault',
          pages: [
            {
              page: 1,
              label: 'Page 1',
              file: 'p1.txt',
              text: 'Arrival in İstanbul recorded on ledger sheet one.',
            },
            {
              page: 2,
              label: 'Page 2',
              file: 'p2.txt',
              text: 'Boston vessel cleared customs on ledger sheet two.',
            },
          ],
        },
      },
    };

    const bundle = makeBundle({
      people: [personTr, personAfter],
      places: [placeTr, placeAfter],
      events: [eventTr, eventAfter],
    });
    const placesById = new Map([
      [placeTr.id, placeTr],
      [placeAfter.id, placeAfter],
    ]);

    const trHits = searchArchive({ query: 'İstanbul', bundle, placesById, readings });
    expect(trHits.map((r) => ({ id: r.id, score: r.score }))).toEqual([
      { id: 'person:p_tr', score: 105 },
      { id: 'place:pl_tr', score: 110 },
      { id: 'event:ev_tr', score: 94 },
      { id: 'reading:src_tr:1', score: 78 },
      { id: 'reading:src_tr:2', score: 74 },
    ]);

    const bostonHits = searchArchive({ query: 'Boston', bundle, placesById, readings });
    expect(bostonHits.map((r) => ({ id: r.id, score: r.score }))).toEqual([
      { id: 'person:p_after', score: 105 },
      { id: 'place:pl_after', score: 110 },
      { id: 'event:ev_after', score: 94 },
      { id: 'reading:src_tr:2', score: 78 },
    ]);
  });

  it('leaps across multi-token misses and preserves late high-severity event ranking', () => {
    const events: ArchiveEvent[] = [
      makeEvent({ id: 'ev_1', title: 'Alder Farm Deed', summary: 'First parcel', severity_rank: 0 }),
      makeEvent({ id: 'ev_2', title: 'Alder Mill Lease', summary: 'Second parcel', severity_rank: 0 }),
      makeEvent({
        id: 'ev_3',
        title: 'Alder Tax Roll',
        summary: 'Third parcel in Michigan',
        severity_rank: 2,
      }),
      makeEvent({ id: 'ev_4', title: 'Alder Estate Note', summary: 'Fourth parcel', severity_rank: 0 }),
      makeEvent({
        id: 'ev_5',
        title: 'Alder Michigan Homestead',
        summary: 'Fifth parcel in Michigan',
        severity_rank: 8,
      }),
    ];
    const bundle = makeBundle({ events });
    const placesById = new Map<string, Place>();

    // Multi-token leapfrog skips ev_1, ev_2, ev_4 and ranks ev_5 (94+8=102) ahead of ev_3 (76+2=78)
    const multi = searchArchive({ query: 'alder michigan', bundle, placesById, limitPerKind: 2 });
    expect(multi.map((r) => ({ id: r.id, score: r.score }))).toEqual([
      { id: 'event:ev_5', score: 102 },
      { id: 'event:ev_3', score: 78 },
    ]);

    // Suffix-max severity prevents premature stop after ev_1/ev_2 when ev_5 has higher severity
    const capped = searchArchive({ query: 'alder', bundle, placesById, limitPerKind: 2 });
    expect(capped.map((r) => ({ id: r.id, score: r.score }))).toEqual([
      { id: 'event:ev_5', score: 102 },
      { id: 'event:ev_3', score: 96 },
    ]);

    // Repeated tokens and single-char prefix queries preserve exact scoring against full query q
    const repeated = searchArchive({ query: 'alder alder', bundle, placesById, limitPerKind: 1 });
    expect(repeated.map((r) => ({ id: r.id, score: r.score }))).toEqual([{ id: 'event:ev_5', score: 84 }]);

    expect(searchArchive({ query: '   ', bundle, placesById })).toEqual([]);
    expect(searchArchive({ query: 'a', bundle, placesById })).toEqual([]);
  });
});
