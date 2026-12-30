import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { edtfToBounds, edtfYear } from './edtf.js';
import {
  appendResidenceSpansForPerson,
  buildPlaceAncestors,
  getProximityPairCache,
  type ResidenceAnchor,
  samePlaceOrWithin15Miles,
} from './residenceSpans.js';
import type { Place, ResidenceSpan } from './schemas/entities.js';

function makePlace(overrides: Partial<Place> & { id: string }): Place {
  return {
    slug: overrides.id,
    name: overrides.id,
    full_name: overrides.id,
    place_type: 'town',
    parent_id: null,
    lat: 40.0,
    lng: -83.0,
    ...overrides,
  };
}

function makeAnchor(id: string, placeId: string, edtf: string): ResidenceAnchor {
  const bounds = edtfToBounds(edtf);
  return {
    id,
    edtf_date: edtf,
    place_id: placeId,
    time_min: bounds ? bounds[0] : 0,
    time_max: bounds ? bounds[1] : 0,
    year: edtfYear(edtf),
  };
}

describe('residenceSpans and place ancestors', () => {
  it('builds ancestor chains and guards against cyclic parent links', () => {
    const places = new Map<string, Place>([
      ['plc_usa', makePlace({ id: 'plc_usa', place_type: 'country', parent_id: null })],
      ['plc_ohio', makePlace({ id: 'plc_ohio', place_type: 'state', parent_id: 'plc_usa' })],
      ['plc_cedar', makePlace({ id: 'plc_cedar', place_type: 'county', parent_id: 'plc_ohio' })],
      ['plc_oak', makePlace({ id: 'plc_oak', place_type: 'town', parent_id: 'plc_cedar' })],
      ['plc_cycle_a', makePlace({ id: 'plc_cycle_a', parent_id: 'plc_cycle_b' })],
      ['plc_cycle_b', makePlace({ id: 'plc_cycle_b', parent_id: 'plc_cycle_a' })],
    ]);

    const anc = buildPlaceAncestors(places);
    expect(anc['plc_oak']).toEqual(['plc_oak', 'plc_cedar', 'plc_ohio', 'plc_usa']);
    expect(anc['plc_cycle_a']).toEqual(['plc_cycle_a', 'plc_cycle_b']);
  });

  it('bridges anchors with Confirmed, Inferred (<=11y), and Possible (<=21y) tiers', () => {
    const places = new Map<string, Place>([
      ['plc_county', makePlace({ id: 'plc_county', place_type: 'county', lat: 40.0, lng: -83.0 })],
      ['plc_town_a', makePlace({ id: 'plc_town_a', parent_id: 'plc_county', lat: 40.0, lng: -83.0 })],
      ['plc_town_b', makePlace({ id: 'plc_town_b', parent_id: 'plc_county', lat: 40.1, lng: -83.0 })],
      ['plc_far', makePlace({ id: 'plc_far', lat: 34.0, lng: -118.0 })],
    ]);

    const anchors: ResidenceAnchor[] = [
      makeAnchor('ev1', 'plc_town_a', '1850'),
      makeAnchor('ev2', 'plc_town_b', '1850'), // overlap -> Confirmed
      makeAnchor('ev3', 'plc_town_a', '1860'), // ~9y gap -> Inferred
      makeAnchor('ev4', 'plc_town_a', '1878'), // ~17y gap -> Possible
      makeAnchor('ev5', 'plc_town_a', '1910'), // >21y gap -> no bridge
      makeAnchor('ev6', 'plc_far', '1912'), // different place -> no bridge
    ];

    expect(samePlaceOrWithin15Miles(places, 'plc_town_a', 'plc_town_b')).toBe(true);
    expect(samePlaceOrWithin15Miles(places, 'plc_town_a', 'plc_far')).toBe(false);

    const spans: ResidenceSpan[] = [];
    appendResidenceSpansForPerson('per_deceased', anchors, places, getProximityPairCache(places), spans, 0);
    expect(spans).toHaveLength(3);
    expect(spans.map((s) => s.confidence_tier)).toEqual(['Confirmed', 'Inferred', 'Possible']);
    expect(spans.map((s) => s.id)).toEqual(['span_0001', 'span_0002', 'span_0003']);
    expect(spans.every((s) => s.person_id === 'per_deceased')).toBe(true);
  });

  it('coalesces co-resident household duplicate anchors at the same place into one Confirmed span', () => {
    const places = new Map<string, Place>([
      ['plc_precinct_1', makePlace({ id: 'plc_precinct_1', lat: 30.0, lng: -98.7 })],
      ['plc_valley_town', makePlace({ id: 'plc_valley_town', lat: 37.6, lng: -120.95 })],
    ]);

    const household1900 = Array.from({ length: 9 }, (_, idx) =>
      makeAnchor(`ev_1900_${String(idx + 1).padStart(2, '0')}`, 'plc_precinct_1', '1900')
    );
    const household1920 = Array.from({ length: 5 }, (_, idx) =>
      makeAnchor(`ev_1920_${String(idx + 1).padStart(2, '0')}`, 'plc_valley_town', '1920')
    );

    const spans1900Only: ResidenceSpan[] = [];
    appendResidenceSpansForPerson(
      'per_alder',
      household1900,
      places,
      getProximityPairCache(places),
      spans1900Only,
      0
    );
    expect(spans1900Only).toHaveLength(1);
    expect(spans1900Only[0]).toMatchObject({
      id: 'span_0001',
      person_id: 'per_alder',
      place_id: 'plc_precinct_1',
      start_year: 1900,
      end_year: 1900,
      confidence_tier: 'Confirmed',
      from_event_id: 'ev_1900_01',
      to_event_id: 'ev_1900_09',
    });

    const combinedSpans: ResidenceSpan[] = [];
    appendResidenceSpansForPerson(
      'per_alder',
      [...household1900, ...household1920],
      places,
      getProximityPairCache(places),
      combinedSpans,
      0
    );
    expect(combinedSpans).toHaveLength(2);
    expect(combinedSpans).toMatchObject([
      {
        id: 'span_0001',
        place_id: 'plc_precinct_1',
        start_year: 1900,
        end_year: 1900,
        confidence_tier: 'Confirmed',
        from_event_id: 'ev_1900_01',
        to_event_id: 'ev_1900_09',
      },
      {
        id: 'span_0002',
        place_id: 'plc_valley_town',
        start_year: 1920,
        end_year: 1920,
        confidence_tier: 'Confirmed',
        from_event_id: 'ev_1920_01',
        to_event_id: 'ev_1920_05',
      },
    ]);
  });

  it('coalesces consecutive same-place same-tier spans and keeps higher confidence on same-year merges', () => {
    const places = new Map<string, Place>([
      ['plc_milltown', makePlace({ id: 'plc_milltown', lat: 40.0, lng: -83.0 })],
    ]);
    const anchors: ResidenceAnchor[] = [
      makeAnchor('ev_1', 'plc_milltown', '1880-01-10'),
      makeAnchor('ev_2', 'plc_milltown', '1880-06-01'),
      makeAnchor('ev_3', 'plc_milltown', '1880-06-01'),
      makeAnchor('ev_4', 'plc_milltown', '1890'),
      makeAnchor('ev_5', 'plc_milltown', '1900'),
    ];

    const spans: ResidenceSpan[] = [];
    appendResidenceSpansForPerson('per_mercer', anchors, places, getProximityPairCache(places), spans, 0);
    expect(spans).toHaveLength(2);
    expect(spans).toMatchObject([
      {
        id: 'span_0001',
        place_id: 'plc_milltown',
        start_year: 1880,
        end_year: 1880,
        confidence_tier: 'Confirmed',
        from_event_id: 'ev_1',
        to_event_id: 'ev_3',
      },
      {
        id: 'span_0002',
        place_id: 'plc_milltown',
        start_year: 1880,
        end_year: 1900,
        confidence_tier: 'Inferred',
        from_event_id: 'ev_3',
        to_event_id: 'ev_5',
      },
    ]);
  });

  it('emits Confirmed standalone spans for explicit closed multi-year intervals including single-anchor persons', () => {
    const places = new Map<string, Place>([
      ['plc_monument_ridge', makePlace({ id: 'plc_monument_ridge', lat: 40.0, lng: -83.0 })],
      ['plc_far_harbor', makePlace({ id: 'plc_far_harbor', lat: 34.0, lng: -118.0 })],
    ]);
    const pairCache = getProximityPairCache(places);

    const soloSpans: ResidenceSpan[] = [];
    appendResidenceSpansForPerson(
      'per_arthur_alder',
      [makeAnchor('ev_solo_span', 'plc_monument_ridge', '1955/1974')],
      places,
      pairCache,
      soloSpans,
      0
    );
    expect(soloSpans).toEqual([
      {
        id: 'span_0001',
        person_id: 'per_arthur_alder',
        place_id: 'plc_monument_ridge',
        time_min: edtfToBounds('1955/1974')?.[0],
        time_max: edtfToBounds('1955/1974')?.[1],
        start_year: 1955,
        end_year: 1974,
        confidence_tier: 'Confirmed',
        from_event_id: 'ev_solo_span',
        to_event_id: 'ev_solo_span',
      },
    ]);

    const directSolo: ResidenceSpan[] = [];
    appendResidenceSpansForPerson(
      'per_arthur_alder',
      [
        {
          id: 'ev_day_span',
          edtf_date: '1824-05-01/1845-03-10',
          place_id: 'plc_monument_ridge',
          time_min: edtfToBounds('1824-05-01/1845-03-10')?.[0] ?? 0,
          time_max: edtfToBounds('1824-05-01/1845-03-10')?.[1] ?? 0,
        },
      ],
      places,
      pairCache,
      directSolo,
      0
    );
    expect(directSolo).toMatchObject([
      {
        id: 'span_0001',
        place_id: 'plc_monument_ridge',
        start_year: 1824,
        end_year: 1845,
        confidence_tier: 'Confirmed',
        from_event_id: 'ev_day_span',
        to_event_id: 'ev_day_span',
      },
    ]);

    const mixedAnchors: ResidenceAnchor[] = [
      makeAnchor('ev_m1', 'plc_monument_ridge', '1947-07/1948-07'),
      makeAnchor('ev_m2', 'plc_far_harbor', '1960'),
      makeAnchor('ev_m3', 'plc_far_harbor', '1965'),
    ];
    const mixedSpans: ResidenceSpan[] = [];
    appendResidenceSpansForPerson('per_arthur_alder', mixedAnchors, places, pairCache, mixedSpans, 0);
    expect(mixedSpans).toMatchObject([
      {
        id: 'span_0001',
        place_id: 'plc_monument_ridge',
        start_year: 1947,
        end_year: 1948,
        confidence_tier: 'Confirmed',
        from_event_id: 'ev_m1',
        to_event_id: 'ev_m1',
      },
      {
        id: 'span_0002',
        place_id: 'plc_far_harbor',
        start_year: 1960,
        end_year: 1965,
        confidence_tier: 'Inferred',
        from_event_id: 'ev_m2',
        to_event_id: 'ev_m3',
      },
    ]);
  });

  it('ignores single-year dates, open-ended intervals, and same-year intervals for standalone spans', () => {
    const places = new Map<string, Place>([
      ['plc_monument_ridge', makePlace({ id: 'plc_monument_ridge', lat: 40.0, lng: -83.0 })],
    ]);
    const pairCache = getProximityPairCache(places);

    for (const ignoredDate of ['1935', '1935~', '1955/', '1955/..', '../1974', '1920-01-17/1920-01-30']) {
      const spans: ResidenceSpan[] = [];
      appendResidenceSpansForPerson(
        'per_arthur_alder',
        [makeAnchor('ev_one', 'plc_monument_ridge', ignoredDate)],
        places,
        pairCache,
        spans,
        0
      );
      expect(spans, `expected no standalone span for '${ignoredDate}'`).toHaveLength(0);
    }

    const emptySpans: ResidenceSpan[] = [];
    appendResidenceSpansForPerson('per_arthur_alder', [], places, pairCache, emptySpans, 0);
    expect(emptySpans).toEqual([]);
  });

  it('uses latest interval year as end_year on bridged anchors and coalesces without duplicate spans', () => {
    const places = new Map<string, Place>([
      ['plc_monument_ridge', makePlace({ id: 'plc_monument_ridge', lat: 40.0, lng: -83.0 })],
      ['plc_neighbor_hill', makePlace({ id: 'plc_neighbor_hill', lat: 40.05, lng: -83.0 })],
    ]);
    const pairCache = getProximityPairCache(places);

    // Bridged ending on a closed multi-year interval: 1974 + 1992-07/2005-08 -> single span 1974..2005
    const endIntervalSpans: ResidenceSpan[] = [];
    appendResidenceSpansForPerson(
      'per_arthur_alder',
      [
        makeAnchor('ev_1974', 'plc_monument_ridge', '1974'),
        makeAnchor('ev_92_05', 'plc_monument_ridge', '1992-07/2005-08'),
      ],
      places,
      pairCache,
      endIntervalSpans,
      0
    );
    expect(endIntervalSpans).toEqual([
      {
        id: 'span_0001',
        person_id: 'per_arthur_alder',
        place_id: 'plc_monument_ridge',
        time_min: edtfToBounds('1974')?.[0],
        time_max: edtfToBounds('1992-07/2005-08')?.[1],
        start_year: 1974,
        end_year: 2005,
        confidence_tier: 'Possible',
        from_event_id: 'ev_1974',
        to_event_id: 'ev_92_05',
      },
    ]);

    // Bridged starting on a closed multi-year interval overlapping a contained anchor: 1955/1974 + 1970 -> 1955..1974
    const startIntervalSpans: ResidenceSpan[] = [];
    appendResidenceSpansForPerson(
      'per_arthur_alder',
      [
        makeAnchor('ev_55_74', 'plc_monument_ridge', '1955/1974'),
        makeAnchor('ev_1970', 'plc_neighbor_hill', '1970'),
      ],
      places,
      pairCache,
      startIntervalSpans,
      0
    );
    expect(startIntervalSpans).toEqual([
      {
        id: 'span_0001',
        person_id: 'per_arthur_alder',
        place_id: 'plc_monument_ridge',
        time_min: edtfToBounds('1955/1974')?.[0],
        time_max: edtfToBounds('1955/1974')?.[1],
        start_year: 1955,
        end_year: 1974,
        confidence_tier: 'Confirmed',
        from_event_id: 'ev_55_74',
        to_event_id: 'ev_1970',
      },
    ]);
  });

  it('property: every span has time_min <= time_max and start_year <= end_year', async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.integer({ min: 1750, max: 1960 }).map((yr) => String(yr)),
            fc
              .tuple(fc.integer({ min: 1750, max: 1940 }), fc.integer({ min: 1, max: 25 }))
              .map(([start, delta]) => `${start}/${start + delta}`)
          ),
          { minLength: 1, maxLength: 6 }
        ),
        (dates) => {
          const places = new Map<string, Place>([
            ['plc_a', makePlace({ id: 'plc_a', lat: 40.0, lng: -83.0 })],
          ]);
          const anchors = dates.map((edtf, idx) => makeAnchor(`ev_${idx}`, 'plc_a', edtf));
          const spans: ResidenceSpan[] = [];
          appendResidenceSpansForPerson('per_x', anchors, places, getProximityPairCache(places), spans, 0);
          for (const span of spans) {
            expect(span.time_min).toBeLessThanOrEqual(span.time_max);
            if (span.start_year !== null && span.end_year !== null) {
              expect(span.start_year).toBeLessThanOrEqual(span.end_year);
            }
            expect(span.person_id).toBe('per_x');
          }
        }
      ),
      { numRuns: 80 }
    );
  });

  it('covers externally populated pairCache, same-county proximity >15mi, unsorted anchors, null years, and span ID formatting across orders of magnitude', () => {
    const places = new Map<string, Place>([
      ['plc_county', makePlace({ id: 'plc_county', place_type: 'county', lat: 40.0, lng: -83.0 })],
      ['plc_west', makePlace({ id: 'plc_west', parent_id: 'plc_county', lat: 40.0, lng: -83.0 })],
      ['plc_east', makePlace({ id: 'plc_east', parent_id: 'plc_county', lat: 40.5, lng: -83.0 })], // ~34 miles apart, same county
      ['plc_state', makePlace({ id: 'plc_state', place_type: 'state', lat: 40.0, lng: -83.0 })],
      ['plc_far1', makePlace({ id: 'plc_far1', parent_id: 'plc_state', lat: 40.0, lng: -83.0 })],
      ['plc_far2', makePlace({ id: 'plc_far2', parent_id: 'plc_state', lat: 41.0, lng: -83.0 })],
    ]);

    expect(samePlaceOrWithin15Miles(places, null, 'plc_west')).toBe(false);
    expect(samePlaceOrWithin15Miles(places, 'plc_west', 'plc_west')).toBe(true);
    expect(samePlaceOrWithin15Miles(places, 'plc_west', 'plc_east')).toBe(true);
    // Repeat call hits nested cache
    expect(samePlaceOrWithin15Miles(places, 'plc_east', 'plc_west')).toBe(true);
    expect(samePlaceOrWithin15Miles(places, 'plc_far1', 'plc_far2')).toBe(false);

    // Pre-populated external pairCache exercises flat string-keyed Map branch
    const externalCache = new Map<string, boolean>([['seed\0entry', true]]);
    const spansExternal: ResidenceSpan[] = [];
    // Empty anchors no-op
    appendResidenceSpansForPerson('per_empty', [], places, externalCache, spansExternal, 0);
    expect(spansExternal).toEqual([]);

    // Unsorted 2-anchor input with external pairCache + same-county fallback + startOffset >= 1000
    const twoUnsorted: ResidenceAnchor[] = [
      makeAnchor('ev_b', 'plc_east', '1860'),
      makeAnchor('ev_a', 'plc_west', '1855'),
    ];
    appendResidenceSpansForPerson('per_two', twoUnsorted, places, externalCache, spansExternal, 1000);
    expect(spansExternal).toHaveLength(1);
    expect(spansExternal[0]?.id).toBe('span_1001');
    expect(spansExternal[0]?.confidence_tier).toBe('Inferred');

    // Second pass with same pairCache hits cached entry; startOffset 10 & 100 cover formatSpanId branches
    const spansMid: ResidenceSpan[] = [];
    appendResidenceSpansForPerson(
      'per_mid',
      [makeAnchor('ev_c', 'plc_west', '1855'), makeAnchor('ev_d', 'plc_east', '1856')],
      places,
      externalCache,
      spansMid,
      10
    );
    expect(spansMid[0]?.id).toBe('span_0011');

    const spansHun: ResidenceSpan[] = [];
    appendResidenceSpansForPerson(
      'per_hun',
      [
        makeAnchor('ev_3', 'plc_far1', '1880'),
        makeAnchor('ev_1', 'plc_west', '1850'),
        {
          id: 'ev_2',
          edtf_date: '',
          place_id: 'plc_west',
          time_min: edtfToBounds('1850')?.[0] ?? 0,
          time_max: edtfToBounds('1850')?.[1] ?? 0,
          year: null,
        },
        makeAnchor('ev_4', 'plc_far2', '1885'),
      ],
      places,
      externalCache,
      spansHun,
      100
    );
    expect(spansHun[0]?.id).toBe('span_0101');
    expect(spansHun[0]?.start_year).toBe(1850);
  });
});
