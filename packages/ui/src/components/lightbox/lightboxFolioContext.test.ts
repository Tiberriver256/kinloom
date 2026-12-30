import type { ArchiveBundle, ArchiveEvent, MediaItem, Person, Place } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  findBundleMediaById,
  formatAccessibleAgeText,
  formatGeoCoordinates,
  isValidLatLng,
  type LightboxArchiveLookup,
  type LightboxFolioContextItem,
  normalizeArchivalMediaKind,
  projectLatLngToMiniMap,
  resolveLightboxLocationPreview,
  resolveLightboxTaggedPeople,
} from './lightboxFolioContext.js';

function makePerson(overrides: Partial<Person> = {}): Person {
  return {
    id: 'per_sidney',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    alt_names: [],
    sex: 'F',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1898-06-15',
    death_edtf: '1970-03-10',
    portrait_url: null,
    birth_year: 1898,
    death_year: 1970,
    event_count: 2,
    media_count: 1,
    primary_place_id: null,
    ...overrides,
  };
}

function makePlace(overrides: Partial<Place> = {}): Place {
  return {
    id: 'plc_springfield',
    slug: 'springfield-illinois',
    name: 'Springfield',
    full_name: 'Springfield, Illinois, United States',
    place_type: 'town',
    parent_id: null,
    lat: 39.7817,
    lng: -89.6501,
    ...overrides,
  };
}

function makeEvent(overrides: Partial<ArchiveEvent> = {}): ArchiveEvent {
  return {
    id: 'evt_picnic',
    title: 'Summer gathering',
    scope: 'family',
    event_kind: 'point_event',
    edtf_date: '1922-08-20',
    display_date: 'August 20, 1922',
    year: 1922,
    time_min: 1922,
    time_max: 1922,
    place_id: 'plc_springfield',
    summary: '',
    participants: [],
    sources: [],
    ...overrides,
  };
}

function makeMedia(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: 'med_porch_1922',
    kind: 'family_photo',
    file: '/media/porch-1922.jpg',
    caption: 'Family porch portrait',
    date_edtf: '1922-08-20',
    person_ids: ['per_sidney'],
    ...overrides,
  };
}

function makeLookup(params: {
  readonly buildMode?: 'public' | 'private';
  readonly people?: readonly Person[];
  readonly places?: readonly Place[];
  readonly events?: readonly ArchiveEvent[];
  readonly media?: readonly MediaItem[];
}): LightboxArchiveLookup {
  const people = [...(params.people ?? [])];
  const places = [...(params.places ?? [])];
  const events = [...(params.events ?? [])];
  const media = params.media ? [...params.media] : undefined;
  const bundle: ArchiveBundle = {
    meta: {
      build_mode: params.buildMode ?? 'public',
      generated_at: '2026-01-01T00:00:00.000Z',
      counts: {
        people: people.length,
        living_redacted: people.filter((p) => p.is_living).length,
        events: events.length,
        residence_spans: 0,
        places: places.length,
        sources: 0,
        media: media?.length ?? 0,
      },
    },
    people,
    events,
    residence_spans: [],
    places,
    place_ancestors: {},
    kinship: [],
    sources: [],
    media,
  };
  return {
    bundle,
    peopleById: new Map(people.map((p) => [p.id, p])),
    placesById: new Map(places.map((p) => [p.id, p])),
    eventsById: new Map(events.map((e) => [e.id, e])),
  };
}

function makeItem(overrides: Partial<LightboxFolioContextItem> = {}): LightboxFolioContextItem {
  return {
    id: 'med_porch_1922',
    url: '/media/porch-1922.jpg',
    caption: 'Family porch portrait',
    ...overrides,
  };
}

describe('lightboxFolioContext pure domain helpers', () => {
  it('normalizes media kinds, validates coordinates, formats hemispheres, and projects mini-map coordinates', () => {
    expect(normalizeArchivalMediaKind(undefined)).toBe('family_photo');
    expect(normalizeArchivalMediaKind('HEADSTONE')).toBe('headstone');
    expect(normalizeArchivalMediaKind('unknown_kind')).toBe('family_photo');

    expect(isValidLatLng(39.78, -89.65)).toBe(true);
    expect(isValidLatLng(-34.6, -58.38)).toBe(true);
    expect(isValidLatLng(91, 0)).toBe(false);
    expect(isValidLatLng(0, -181)).toBe(false);
    expect(isValidLatLng(Number.NaN, 10)).toBe(false);
    expect(isValidLatLng('39.78', -89.65)).toBe(false);

    expect(formatGeoCoordinates(39.7817, -89.6501)).toBe('39.78° N, 89.65° W');
    expect(formatGeoCoordinates(-34.6037, -58.3816)).toBe('34.60° S, 58.38° W');
    expect(formatGeoCoordinates(-33.8688, 151.2093)).toBe('33.87° S, 151.21° E');
    expect(formatGeoCoordinates(35.6762, 139.6503)).toBe('35.68° N, 139.65° E');
    expect(formatGeoCoordinates(-0, -0)).toBe('0.00° N, 0.00° E');

    // Equator + Prime Meridian projects to center of 240x120 viewBox
    expect(projectLatLngToMiniMap(0, 0)).toEqual({ x: 120, y: 60 });
    // Southern & Western Hemisphere projects to lower-left quadrant
    expect(projectLatLngToMiniMap(-34.6037, -58.3816)).toEqual({ x: 81.1, y: 83.1 });
    // Extreme poles and antimeridian clamp cleanly within 6px edge padding
    expect(projectLatLngToMiniMap(90, -180)).toEqual({ x: 6, y: 6 });
    expect(projectLatLngToMiniMap(-90, 180)).toEqual({ x: 234, y: 114 });

    expect(
      formatAccessibleAgeText({ age: 24, minAge: 24, maxAge: 24, approximate: false, label: 'age 24' })
    ).toBe('age 24');
    expect(
      formatAccessibleAgeText({ age: 24, minAge: 24, maxAge: 24, approximate: true, label: 'age ~24' })
    ).toBe('approximately age 24');
    expect(formatAccessibleAgeText({ minAge: 22, maxAge: 25, approximate: true, label: 'age 22–25' })).toBe(
      'approximately ages 22 to 25'
    );

    expect(findBundleMediaById(null, 'med_1')).toBeUndefined();
    expect(findBundleMediaById(makeLookup({ media: [] }).bundle, 'med_1')).toBeUndefined();
  });

  it('computes exact, approximate, and range ages for tagged people and suppresses memorials, missing dates, and living people in public mode', () => {
    const sidney = makePerson({
      id: 'per_sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      birth_edtf: '1898-06-15',
      death_edtf: '1970-03-10',
    });
    const zhang = makePerson({
      id: 'per_zhang',
      slug: 'zhang-wei',
      full_name: 'Zhang Wei',
      birth_edtf: '1895~',
      death_edtf: '1965',
      birth_year: 1895,
      death_year: 1965,
    });
    const undated = makePerson({
      id: 'per_undated',
      slug: 'casey-bell',
      full_name: 'Casey Bell',
      birth_edtf: '',
      death_edtf: '',
      birth_year: null,
      death_year: null,
    });
    const livingAdult = makePerson({
      id: 'per_alex',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      is_living: true,
      birth_edtf: '1902-01-10',
      death_edtf: '',
      birth_year: 1902,
      death_year: null,
    });
    const redactedLiving = makePerson({
      id: 'per_living',
      slug: 'living-person',
      full_name: 'Living',
      is_living: true,
      birth_edtf: '',
      death_edtf: '',
      birth_year: null,
      death_year: null,
    });

    // Public mode: exact age, approx age, undated person, living adult suppressed, redacted placeholder suppressed
    const publicLookup = makeLookup({
      buildMode: 'public',
      people: [sidney, zhang, undated, livingAdult, redactedLiving],
      media: [
        makeMedia({
          id: 'med_group',
          date_edtf: '1922-08-20',
          person_ids: ['per_sidney', 'per_zhang', 'per_undated', 'per_alex', 'per_living', 'per_missing', ''],
        }),
      ],
    });
    const publicPeople = resolveLightboxTaggedPeople(makeItem({ id: 'med_group' }), publicLookup);
    expect(publicPeople).toEqual([
      {
        id: 'per_sidney',
        slug: 'sidney-jones',
        name: 'Sidney Jones',
        isRedacted: false,
        ageLabel: 'age 24',
        ageAccessibleText: 'age 24',
        ageApproximate: false,
      },
      {
        id: 'per_zhang',
        slug: 'zhang-wei',
        name: 'Zhang Wei',
        isRedacted: false,
        ageLabel: 'age ~27',
        ageAccessibleText: 'approximately age 27',
        ageApproximate: true,
      },
      {
        id: 'per_undated',
        slug: 'casey-bell',
        name: 'Casey Bell',
        isRedacted: false,
        ageLabel: null,
        ageAccessibleText: null,
        ageApproximate: false,
      },
      {
        id: 'per_alex',
        slug: 'alex-garcia',
        name: 'Alex Garcia',
        isRedacted: false,
        ageLabel: null,
        ageAccessibleText: null,
        ageApproximate: false,
      },
      {
        id: 'per_living',
        slug: null,
        name: 'Living',
        isRedacted: true,
        ageLabel: null,
        ageAccessibleText: null,
        ageApproximate: false,
      },
    ]);

    // Private mode: living adult computes exact age, redacted placeholder still suppressed
    const privateLookup = makeLookup({
      buildMode: 'private',
      people: [livingAdult, redactedLiving],
      media: [
        makeMedia({
          id: 'med_private',
          date_edtf: '1922-08-20',
          person_ids: ['per_alex', 'per_living'],
        }),
      ],
    });
    expect(resolveLightboxTaggedPeople(makeItem({ id: 'med_private' }), privateLookup)).toEqual([
      {
        id: 'per_alex',
        slug: 'alex-garcia',
        name: 'Alex Garcia',
        isRedacted: false,
        ageLabel: 'age 20',
        ageAccessibleText: 'age 20',
        ageApproximate: false,
      },
      {
        id: 'per_living',
        slug: null,
        name: 'Living',
        isRedacted: true,
        ageLabel: null,
        ageAccessibleText: null,
        ageApproximate: false,
      },
    ]);

    // Memorial/headstone media suppresses ages completely
    const headstoneLookup = makeLookup({
      buildMode: 'private',
      people: [sidney],
      media: [
        makeMedia({
          id: 'med_headstone',
          kind: 'headstone',
          caption: 'Oak Hill gravestone',
          date_edtf: '1971',
          person_ids: ['per_sidney'],
        }),
      ],
    });
    expect(resolveLightboxTaggedPeople(makeItem({ id: 'med_headstone' }), headstoneLookup)).toEqual([
      {
        id: 'per_sidney',
        slug: 'sidney-jones',
        name: 'Sidney Jones',
        isRedacted: false,
        ageLabel: null,
        ageAccessibleText: null,
        ageApproximate: false,
      },
    ]);

    // Explicit item.people without ArchiveDataContext defaults fail-closed to public mode and deduplicates IDs
    const standalone = resolveLightboxTaggedPeople(
      makeItem({
        id: 'med_standalone',
        dateEdtf: '1920/1925',
        caption: '',
        people: [
          { id: '', full_name: 'Ignored', is_living: false },
          { id: 'per_sidney', full_name: 'Sidney Jones', is_living: false, birth_year: 1898 },
          { id: 'per_sidney', full_name: 'Sidney Jones Duplicate', is_living: false, birth_year: 1898 },
          { id: 'per_alex', full_name: 'Alex Garcia', is_living: true, birth_edtf: '1902-01-10' },
        ],
      }),
      null
    );
    expect(standalone).toEqual([
      {
        id: 'per_sidney',
        slug: null,
        name: 'Sidney Jones',
        isRedacted: false,
        ageLabel: 'age 22–27',
        ageAccessibleText: 'approximately ages 22 to 27',
        ageApproximate: true,
      },
      {
        id: 'per_alex',
        slug: null,
        name: 'Alex Garcia',
        isRedacted: false,
        ageLabel: null,
        ageAccessibleText: null,
        ageApproximate: false,
      },
    ]);

    // Explicit item.personIds resolves against archive peopleById even when media is absent from bundle
    const byExplicitIds = resolveLightboxTaggedPeople(
      makeItem({ id: 'med_unindexed', personIds: ['per_sidney', 'per_sidney'], dateEdtf: '' }),
      publicLookup
    );
    expect(byExplicitIds).toEqual([
      {
        id: 'per_sidney',
        slug: 'sidney-jones',
        name: 'Sidney Jones',
        isRedacted: false,
        ageLabel: null,
        ageAccessibleText: null,
        ageApproximate: false,
      },
    ]);

    // No people linked -> empty array
    expect(resolveLightboxTaggedPeople(makeItem({ id: 'med_unknown' }), publicLookup)).toEqual([]);
    expect(resolveLightboxTaggedPeople(makeItem({ id: 'med_unknown' }), null)).toEqual([]);
  });

  it('resolves geolocated places from direct item, place_id/place_ids, extensions, and linked events while skipping unlocated or invalid records', () => {
    const country = makePlace({
      id: 'plc_ar',
      slug: 'argentina',
      name: 'Argentina',
      full_name: 'Argentina',
      place_type: 'country',
      parent_id: null,
      lat: -38.4161,
      lng: -63.6167,
    });
    const buenosAires = makePlace({
      id: 'plc_ba',
      slug: 'buenos-aires',
      name: 'Buenos Aires',
      full_name: 'Buenos Aires',
      place_type: 'town',
      parent_id: 'plc_ar',
      lat: -34.6037,
      lng: -58.3816,
    });
    const springfield = makePlace({
      id: 'plc_springfield',
      slug: 'springfield-illinois',
      name: 'Springfield',
      full_name: 'Springfield, Illinois, United States',
      lat: 39.7817,
      lng: -89.6501,
    });
    const altFullName = makePlace({
      id: 'plc_harbor',
      slug: 'harbor-town',
      name: 'Harbor',
      full_name: 'Old Harbor District, Maine',
      lat: 44.39,
      lng: -68.2,
    });
    const orphanParentPlace = makePlace({
      id: 'plc_orphan',
      slug: 'orphan-town',
      name: 'Orphan Town',
      full_name: 'Orphan Town',
      parent_id: 'plc_missing_parent',
      lat: 10.5,
      lng: 20.5,
    });

    const lookup = makeLookup({
      places: [country, buenosAires, springfield, altFullName, orphanParentPlace],
      events: [makeEvent({ id: 'evt_springfield', place_id: 'plc_springfield' })],
      media: [
        makeMedia({ id: 'med_via_event', event_id: 'evt_springfield' }),
        makeMedia({ id: 'med_via_ext_single', extensions: { place_id: 'plc_ba' } }),
        makeMedia({ id: 'med_via_ext_multi', extensions: { place_ids: [42, '  ', 'plc_harbor'] } }),
        makeMedia({ id: 'med_unlocated' }),
      ],
    });

    // Event-linked place with standard full_name prefix stripping
    expect(resolveLightboxLocationPreview(makeItem({ id: 'med_via_event' }), lookup)).toEqual({
      name: 'Springfield',
      regionLabel: 'Illinois, United States',
      lat: 39.7817,
      lng: -89.6501,
      formattedCoords: '39.78° N, 89.65° W',
      point: { x: 60.2, y: 33.5 },
      placePath: '/place/springfield-illinois',
      mapPath: '/map?place=springfield-illinois',
      ariaLabel: 'Offline location map showing Springfield, Illinois, United States at 39.78° N, 89.65° W',
    });

    // Media extension place_id + parent_id ancestor region fallback (Southern & Western Hemisphere)
    expect(resolveLightboxLocationPreview(makeItem({ id: 'med_via_ext_single' }), lookup)).toEqual({
      name: 'Buenos Aires',
      regionLabel: 'Argentina',
      lat: -34.6037,
      lng: -58.3816,
      formattedCoords: '34.60° S, 58.38° W',
      point: { x: 81.1, y: 83.1 },
      placePath: '/place/buenos-aires',
      mapPath: '/map?place=buenos-aires',
      ariaLabel: 'Offline location map showing Buenos Aires, Argentina at 34.60° S, 58.38° W',
    });

    // Media extension place_ids + full_name not starting with `name,`
    expect(resolveLightboxLocationPreview(makeItem({ id: 'med_via_ext_multi' }), lookup)).toMatchObject({
      name: 'Harbor',
      regionLabel: 'Old Harbor District, Maine',
      formattedCoords: '44.39° N, 68.20° W',
    });

    // Item-level placeId / placeIds / extensions
    expect(resolveLightboxLocationPreview(makeItem({ placeId: 'plc_orphan' }), lookup)).toMatchObject({
      name: 'Orphan Town',
      regionLabel: null,
      formattedCoords: '10.50° N, 20.50° E',
      ariaLabel: 'Offline location map showing Orphan Town at 10.50° N, 20.50° E',
    });
    expect(
      resolveLightboxLocationPreview(makeItem({ placeIds: ['plc_missing', 'plc_ar'] }), lookup)
    ).toMatchObject({
      name: 'Argentina',
      regionLabel: null,
      formattedCoords: '38.42° S, 63.62° W',
    });
    expect(
      resolveLightboxLocationPreview(makeItem({ extensions: { place_id: 'plc_springfield' } }), lookup)
    ).toMatchObject({
      name: 'Springfield',
    });

    // Runtime media record with direct place_id / place_ids properties
    const directPlaceMedia = Object.assign(makeMedia({ id: 'med_direct_place' }), {
      place_id: 'plc_ba',
      place_ids: ['plc_springfield'],
    });
    const directLookup = makeLookup({
      places: [country, buenosAires, springfield],
      media: [directPlaceMedia],
    });
    expect(resolveLightboxLocationPreview(makeItem({ id: 'med_direct_place' }), directLookup)).toMatchObject({
      name: 'Buenos Aires',
    });

    // Direct item.place without slug still renders and links to /map
    expect(
      resolveLightboxLocationPreview(
        makeItem({
          place: {
            name: 'Sydney Cove',
            full_name: 'Sydney Cove, New South Wales, Australia',
            lat: -33.8568,
            lng: 151.2153,
          },
        }),
        null
      )
    ).toEqual({
      name: 'Sydney Cove',
      regionLabel: 'New South Wales, Australia',
      lat: -33.8568,
      lng: 151.2153,
      formattedCoords: '33.86° S, 151.22° E',
      point: { x: 220.8, y: 82.6 },
      placePath: null,
      mapPath: '/map',
      ariaLabel:
        'Offline location map showing Sydney Cove, New South Wales, Australia at 33.86° S, 151.22° E',
    });

    // Unlocated or invalid coordinates return null cleanly
    expect(resolveLightboxLocationPreview(makeItem({ id: 'med_unlocated' }), lookup)).toBeNull();
    expect(
      resolveLightboxLocationPreview(makeItem({ place: { name: 'Bad', lat: Number.NaN, lng: 10 } }), null)
    ).toBeNull();
    expect(resolveLightboxLocationPreview(makeItem({ id: 'med_unlocated' }), null)).toBeNull();
  });
});
