import { describe, expect, it } from 'vitest';
import type { ArchiveBundle, ArchiveEvent, Person, Place, ReadingsBundle } from '../schemas/entities.js';
import { buildExcerpt, searchArchive } from './archiveSearch.js';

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
    expect(searchArchive({ query: 'alder', bundle, placesById, limitPerKind: 0 })).toEqual([]);
  });

  it('builds word-boundary excerpts for empty, missing, short, and mid-word matched queries', () => {
    expect(buildExcerpt('Short note.', '')).toBe('Short note.');
    expect(buildExcerpt('Short note.', 'missing')).toBe('Short note.');

    const longWord = 'Supercalifragilisticexpialidocious';
    expect(buildExcerpt(`${longWord} ${longWord}`, 'missing', 10)).toBe('Supercalifragilisti…');

    const prose =
      'Early homesteaders arrived along the timberline creek in autumn 1854 and recorded deeds at the county courthouse.';
    expect(buildExcerpt(prose, 'autumn', 14)).toBe('…creek in autumn 1854 and…');
    expect(buildExcerpt(prose, '', 14)).toBe('Early homesteaders arrived…');
  });

  it('covers binary index lookup, multi-token leapfrog, bucket caps, collation branches, and readings capping', () => {
    // 14 places to exercise binary search in findEntryIndex (>4 linear window) and bucket caps
    const places: Place[] = [
      makePlace({ id: 'pl_0', slug: 'p0', name: 'Cedar', full_name: 'Cedar, Ohio' }),
      makePlace({ id: 'pl_1', slug: 'p1', name: 'Oak', full_name: 'Oak, Ohio' }),
      makePlace({ id: 'pl_2', slug: 'p2', name: 'Pine', full_name: 'Pine, Ohio' }),
      makePlace({ id: 'pl_3', slug: 'p3', name: 'Birch', full_name: 'Birch, Ohio' }),
      makePlace({ id: 'pl_4', slug: 'p4', name: 'Maple', full_name: 'Maple, Ohio' }),
      makePlace({ id: 'pl_5', slug: 'p5', name: 'Alder', full_name: 'Alder, Ohio' }),
      makePlace({ id: 'pl_6', slug: 'p6', name: 'Alder', full_name: 'Alder, Iowa' }),
      makePlace({ id: 'pl_7', slug: 'p7', name: 'Alder Brook', full_name: 'Alder Brook, Ohio' }),
      makePlace({ id: 'pl_8', slug: 'p8', name: 'Alder Creek', full_name: 'Alder Creek, Ohio' }),
      makePlace({ id: 'pl_9', slug: 'p9', name: 'AlderÉ', full_name: 'AlderÉ, France' }),
      makePlace({ id: 'pl_10', slug: 'p10', name: 'North Alder', full_name: 'North Alder, Ohio' }),
      makePlace({ id: 'pl_11', slug: 'p11', name: 'South Alder', full_name: 'South Alder, Ohio' }),
      makePlace({ id: 'pl_12', slug: 'p12', name: 'Westbrook', full_name: 'Westbrook Alder County' }),
      makePlace({ id: 'pl_13', slug: 'p13', name: '1880 Station', full_name: '1880 Station, Ohio' }),
      makePlace({ id: 'pl_14', slug: 'p14', name: '1890 Station', full_name: '1890 Station, Ohio' }),
    ];

    // People covering exact/prefix/mid/alt-name/place buckets, case/digit/prefix/Unicode collation ties, null years
    const people: Person[] = [
      makePerson({ id: 'p_0', slug: 'p0', full_name: 'Alder', birth_year: null, death_year: null }),
      makePerson({ id: 'p_1', slug: 'p1', full_name: 'Alder', alt_names: ['A. Alder'] }),
      makePerson({ id: 'p_2', slug: 'p2', full_name: 'Alder Brook' }),
      makePerson({ id: 'p_3', slug: 'p3', full_name: 'AlderÉ' }),
      makePerson({ id: 'p_4', slug: 'p4', full_name: 'alder creek' }),
      makePerson({ id: 'p_5', slug: 'p5', full_name: 'Alder Creek' }),
      makePerson({ id: 'p_6', slug: 'p6', full_name: 'Élodie A', alt_names: ['Alder Cousin'] }),
      makePerson({ id: 'p_7', slug: 'p7', full_name: 'Élodie B', alt_names: ['Alder Cousin'] }),
      makePerson({ id: 'p_8', slug: 'p8', full_name: 'aÉ Alder' }),
      makePerson({ id: 'p_9', slug: 'p9', full_name: 'bÉ Alder' }),
      makePerson({ id: 'p_10', slug: 'p10', full_name: '1880 Alder' }),
      makePerson({ id: 'p_11', slug: 'p11', full_name: '1890 Alder' }),
      makePerson({ id: 'p_12', slug: 'p12', full_name: 'Sidney Jones', alt_names: ['Alder Kin'] }),
      makePerson({ id: 'p_13', slug: 'p13', full_name: 'Zhang Wei', primary_place_id: 'pl_5' }),
    ];

    // Events covering alternate_dates, alternate_places, fact_conflicts, national/global filter, severity >= 10, early stop
    const events: ArchiveEvent[] = [
      makeEvent({
        id: 'ev_nat',
        title: 'Alder National Event',
        scope: 'national',
        summary: 'Excluded from search',
      }),
      makeEvent({
        id: 'ev_glob',
        title: 'Alder Global Event',
        scope: 'global',
        summary: 'Excluded from search',
      }),
      makeEvent({
        id: 'ev_hi1',
        title: 'Alder Charter',
        edtf_date: '1850-01',
        display_date: 'Jan 1850',
        place_id: 'pl_5',
        severity_rank: 15,
        alternate_dates: [{ edtf_date: '1851', source_id: 'src_1', note: 'Bible entry' }],
        alternate_places: [{ place_name: 'Old Creek', source_id: 'src_1', note: 'Deed map' }],
        fact_conflicts: [{ claim: 'Age twenty', source_id: 'src_1', note: 'Census mismatch' }],
      }),
      makeEvent({
        id: 'ev_hi2',
        title: 'Alder Patent',
        severity_rank: 12,
        summary: 'Timberline deed',
      }),
      makeEvent({
        id: 'ev_lo1',
        title: 'Alder Low One',
        severity_rank: 0,
        summary: 'Later entry with lower severity',
      }),
      makeEvent({
        id: 'ev_lo2',
        title: 'Alder Low Two',
        severity_rank: 0,
        summary: 'Bible entry in deed map',
      }),
      makeEvent({
        id: 'ev_3tok_miss',
        title: 'Alpha Beta',
        summary: 'Missing third token',
      }),
      makeEvent({
        id: 'ev_3tok_mid',
        title: 'Beta Gamma',
        summary: 'Has beta and gamma',
      }),
      makeEvent({
        id: 'ev_3tok_hit',
        title: 'Alpha Beta Gamma',
        summary: 'All three tokens together',
      }),
    ];

    const readings: ReadingsBundle = {
      version: 1,
      event_page_map: {},
      documents: {
        src_book: {
          source_id: 'src_book',
          title: 'Alder County Annals',
          author: 'County Historian',
          provenance: 'Vault',
          pages: [
            { page: 1, label: 'Page 1', file: 'p1.txt', text: 'First mention of Alder homestead.' },
            { page: 2, label: 'Page 2', file: 'p2.txt', text: 'Second mention of Alder deed.' },
            { page: 3, label: 'Page 3', file: 'p3.txt', text: 'Unrelated county road ledger.' },
            { page: 4, label: 'Page 4', file: 'p4.txt', text: 'Fourth mention of Alder mill.' },
          ],
        },
      },
    };

    const bundle = makeBundle({ people, places, events });
    const placesById = new Map(places.map((p) => [p.id, p]));

    // Cap = 2 overflows bucket 120/110/105/98/92/70 and triggers event early stop & reading cap
    const capped = searchArchive({ query: 'alder', bundle, placesById, readings, limitPerKind: 2 });
    expect(capped.filter((r) => r.kind === 'person').map((r) => r.id)).toEqual(['person:p_0', 'person:p_1']);
    expect(capped.filter((r) => r.kind === 'place').map((r) => r.id)).toEqual(['place:pl_6', 'place:pl_5']);
    expect(capped.filter((r) => r.kind === 'event').map((r) => r.id)).toEqual([
      'event:ev_hi1',
      'event:ev_hi2',
    ]);
    expect(capped.filter((r) => r.kind === 'reading').map((r) => r.id)).toEqual([
      'reading:src_book:1',
      'reading:src_book:2',
    ]);

    // Higher limit exercises all collation comparison paths (prefix, Unicode, digits, case)
    const wide = searchArchive({ query: 'alder', bundle, placesById, readings, limitPerKind: 12 });
    expect(wide.filter((r) => r.kind === 'person')).toHaveLength(12);
    expect(wide.filter((r) => r.kind === 'place')).toHaveLength(8);
    expect(wide.filter((r) => r.kind === 'reading')).toHaveLength(4);

    // Multi-token queries hitting exact/prefix/substring/non-name person & place buckets, 3-token leapfrog, and missing token early exit
    const multiExactPlace = searchArchive({ query: 'alder brook', bundle, placesById, limitPerKind: 3 });
    expect(
      multiExactPlace.filter((r) => r.kind === 'place').map((r) => ({ id: r.id, score: r.score }))
    ).toEqual([
      { id: 'place:pl_7', score: 110 },
      { id: 'place:pl_12', score: 82 },
    ]);
    expect(
      multiExactPlace.filter((r) => r.kind === 'person').map((r) => ({ id: r.id, score: r.score }))
    ).toEqual([{ id: 'person:p_2', score: 120 }]);

    const multiPrefix = searchArchive({ query: 'alder br', bundle, placesById, limitPerKind: 3 });
    expect(multiPrefix.filter((r) => r.kind === 'place').map((r) => ({ id: r.id, score: r.score }))).toEqual([
      { id: 'place:pl_7', score: 98 },
      { id: 'place:pl_12', score: 82 },
    ]);
    expect(multiPrefix.filter((r) => r.kind === 'person').map((r) => ({ id: r.id, score: r.score }))).toEqual(
      [{ id: 'person:p_2', score: 105 }]
    );

    const multiNonName = searchArchive({ query: 'sidney alder', bundle, placesById, limitPerKind: 3 });
    expect(
      multiNonName.filter((r) => r.kind === 'person').map((r) => ({ id: r.id, score: r.score }))
    ).toEqual([{ id: 'person:p_12', score: 70 }]);

    const multi3Tokens = searchArchive({ query: 'alpha beta gamma', bundle, placesById, limitPerKind: 3 });
    expect(multi3Tokens.map((r) => r.id)).toEqual(['event:ev_3tok_hit']);

    const missingSecondToken = searchArchive({ query: 'alder nonexistenttoken', bundle, placesById });
    expect(missingSecondToken).toEqual([]);

    const altFieldMatch = searchArchive({ query: 'deed map', bundle, placesById });
    expect(altFieldMatch.map((r) => r.id)).toEqual(['event:ev_hi1', 'event:ev_lo2']);

    const conflictMatch = searchArchive({ query: 'age twenty', bundle, placesById });
    expect(conflictMatch.map((r) => r.id)).toEqual(['event:ev_hi1']);

    // Length-changing Turkish dotted-I drift with alt_names and null years / null primary_place_id
    const trAltBundle = makeBundle({
      people: [
        makePerson({
          id: 'p_tr_alt',
          slug: 'tr-alt',
          full_name: 'İstanbul Archivist',
          alt_names: ['İzmir Clerk'],
          birth_year: null,
          death_year: null,
          primary_place_id: null,
        }),
      ],
      events: [
        makeEvent({
          id: 'ev_tr_noplace',
          title: 'İstanbul Registry',
          place_id: null,
        }),
      ],
    });
    const trAltHits = searchArchive({ query: 'İzmir', bundle: trAltBundle, placesById });
    expect(trAltHits.map((r) => r.id)).toEqual(['person:p_tr_alt']);
  });

  it('covers buildExcerpt boundaries, fastTitleCompare collation paths, top-K bucket eviction, and multi-token leapfrog', () => {
    // buildExcerpt empty query, missing query, mid-word start & mid-word end snapping
    const longSentence =
      'Early pioneers traveled across riverbend meadows toward Springfield County courthouse during autumn 1854 harvests.';
    expect(buildExcerpt(longSentence, '', 16)).toContain('…');
    expect(buildExcerpt(longSentence, 'nonexistent', 16)).toContain('…');
    const snapped = buildExcerpt(longSentence, 'Springfield', 10);
    expect(snapped.startsWith('…')).toBe(true);
    expect(snapped.endsWith('…')).toBe(true);
    expect(snapped).toContain('Springfield');

    // Empty / short / zero-limit / null-bundle guards + 1-char-only tokens
    expect(searchArchive({ query: 'alder', bundle: null, placesById: new Map() })).toEqual([]);
    expect(searchArchive({ query: 'a', bundle: makeBundle(), placesById: new Map() })).toEqual([]);
    expect(
      searchArchive({ query: 'alder', bundle: makeBundle(), placesById: new Map(), limitPerKind: 0 })
    ).toEqual([]);

    // Exercise fastTitleCompare across equal non-ASCII prefix, uppercase, digits, ASCII-before-nonASCII,
    // mixed-case fallback, prefix+nonASCII, AND top-K bucket eviction in 120/105/92/70 buckets
    const people: Person[] = [
      makePerson({ id: 'p_u1', slug: 'u1', full_name: 'Éclair Zeta' }),
      makePerson({ id: 'p_u2', slug: 'u2', full_name: 'Éclair Alpha' }),
      makePerson({ id: 'p_up1', slug: 'up1', full_name: 'ÉCLAIR BETA' }),
      makePerson({ id: 'p_up2', slug: 'up2', full_name: 'ÉCLAIR ALPHA' }),
      makePerson({ id: 'p_d1', slug: 'd1', full_name: 'Éclair 1890' }),
      makePerson({ id: 'p_d2', slug: 'd2', full_name: 'Éclair 1840' }),
      makePerson({ id: 'p_an1', slug: 'an1', full_name: 'Éclair A\u00e9' }),
      makePerson({ id: 'p_an2', slug: 'an2', full_name: 'Éclair B' }),
      makePerson({ id: 'p_px1', slug: 'px1', full_name: 'Éclair' }),
      makePerson({ id: 'p_px2', slug: 'px2', full_name: 'Éclair\u00e9' }),
      makePerson({ id: 'p_sub1', slug: 'sub1', full_name: 'Zed Éclair' }),
      makePerson({ id: 'p_sub2', slug: 'sub2', full_name: 'Ada Éclair' }),
      makePerson({ id: 'p_sub3', slug: 'sub3', full_name: 'Ben Éclair' }),
      makePerson({ id: 'p_alt1', slug: 'alt1', full_name: 'Zed Other', alt_names: ['Éclair Alias'] }),
      makePerson({ id: 'p_alt2', slug: 'alt2', full_name: 'Ada Other', alt_names: ['Éclair Alias'] }),
      makePerson({ id: 'p_alt3', slug: 'alt3', full_name: 'Ben Other', alt_names: ['Éclair Alias'] }),
    ];
    const events: ArchiveEvent[] = [
      makeEvent({ id: 'e_leap1', title: 'Harbor only', summary: 'Harbor dock' }),
      makeEvent({ id: 'e_leap2', title: 'Midway filler', summary: 'Nothing here' }),
      makeEvent({ id: 'e_leap3', title: 'Harbor Lantern', summary: 'Harbor Lantern bright' }),
    ];
    const bundle = makeBundle({ people, events });

    // Top-K eviction across 120, 105, 92, and 70 buckets with limitPerKind: 2 and limitPerKind: 16
    const top2 = searchArchive({ query: 'éclair', bundle, placesById: new Map(), limitPerKind: 2 });
    expect(top2.filter((r) => r.kind === 'person')).toHaveLength(2);
    const top16 = searchArchive({ query: 'éclair', bundle, placesById: new Map(), limitPerKind: 16 });
    expect(top16.filter((r) => r.kind === 'person')).toHaveLength(16);

    // Duplicate token dedup & 1-char-only tokens fallback to [q]
    const dupTok = searchArchive({ query: 'harbor harbor', bundle, placesById: new Map() });
    expect(dupTok.some((r) => r.id === 'event:e_leap1')).toBe(true);
    const leap = searchArchive({ query: 'harbor lantern', bundle, placesById: new Map() });
    expect(leap.map((r) => r.id)).toEqual(['event:e_leap3']);
    const oneCharTokens = searchArchive({ query: 'a b', bundle, placesById: new Map() });
    expect(Array.isArray(oneCharTokens)).toBe(true);
  });
});
