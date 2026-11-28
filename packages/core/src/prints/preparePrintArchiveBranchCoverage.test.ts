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
          time_min: null,
          time_max: null,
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
    expect(prepared.milestoneEvents.length).toBeLessThanOrEqual(12);
    expect(prepared.placeFrieze.length).toBeGreaterThanOrEqual(2);

    const rendered = renderArchivalWallPrint(bundle, {
      preset: 'spacetime-tapestry',
      mediaBaseUrl: 'https://cdn.example/',
    });
    expect(rendered.svg).toContain('Aberdeen Harbor');
  });
});
