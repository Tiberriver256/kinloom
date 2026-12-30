import type { ArchiveEvent, Place, TimeSnapshot } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  extractFirstSentence,
  filterTimeSnapshotByCategory,
  formatArchivalProse,
  formatCountWithUnit,
  formatGeographicCoordinates,
  formatUsNumber,
  formatYearSpan,
  hasVerifiedEventCitation,
} from './timeFormatting.js';

describe('timeFormatting institutional editorial rules', () => {
  it('uses en-dashes for closed ranges and never pairs en-dash with between or from', () => {
    expect(formatYearSpan(1850, 1863)).toBe('1850–1863');
    expect(formatArchivalProse('Built 1850-1863 on the ridge.')).toBe('Built 1850–1863 on the ridge.');
    expect(formatArchivalProse('Settled between 1850-1863 and farmed from 1917-1923.')).toBe(
      'Settled between 1850 and 1863 and farmed from 1917 to 1923.'
    );
    expect(formatArchivalProse('Active between 1850–1863; served from 1917–1923.')).toBe(
      'Active between 1850 and 1863; served from 1917 to 1923.'
    );
  });

  it('formats plural decades without apostrophes and keeps downward apostrophes on elided decades', () => {
    expect(formatArchivalProse(`Moved in the 1980's after the '70s boom.`)).toBe(
      'Moved in the 1980s after the ’70s boom.'
    );
  });

  it('preserves straight primes and minus signs on coordinates and measurements without curly quotes', () => {
    expect(formatGeographicCoordinates(39.78, -89.65, 'dms')).toBe(`39°46'48"N, 89°39'00"W`);
    expect(formatGeographicCoordinates(39.78, -89.65, 'dms-prime')).toBe('39°46′48″N, 89°39′00″W');
    expect(formatGeographicCoordinates(39.78, -89.65, 'signed-decimal')).toBe('39.78°, −89.65°');
    expect(formatGeographicCoordinates(39.78, -89.65, 'signed-dms')).toBe('39° 46′ 48″, −89° 39′ 00″');

    expect(formatArchivalProse(`Surveyed at -118° 19' 36.9" and −118° 19′ 36.9″ with a 6' 10" rod.`)).toBe(
      `Surveyed at −118° 19' 36.9" and −118° 19′ 36.9″ with a 6' 10" rod.`
    );
  });

  it('normalizes era designations without periods and places AD before year numbers', () => {
    expect(formatArchivalProse('Inscribed 50 A.D. and dated to 176 B.C.E.')).toBe(
      'Inscribed AD 50 and dated to 176 BCE'
    );
  });

  it('does not split sentences on scholarly or honorific abbreviations', () => {
    expect(extractFirstSentence('Built ca. 1881 near St. Louis. Restored in 1910.')).toBe(
      'Built ca. 1881 near St. Louis.'
    );
    expect(extractFirstSentence('Sgt. Rock led the U.K. survey in 1912. Returned home.')).toBe(
      'Sgt. Rock led the U.K. survey in 1912.'
    );
  });

  it('converts exact double hyphens to em-dashes while preserving single and triple-plus hyphens', () => {
    expect(formatArchivalProse('--start--')).toBe('—start—');
    expect(formatArchivalProse('one-two--three---four----five')).toBe('one-two—three---four----five');
    expect(formatArchivalProse('---')).toBe('---');
    expect(formatArchivalProse('--')).toBe('—');
  });

  it('filters Cited only by verified non-GEDCOM citations and narrows Residences to residence anchors/spans without unlocated people', () => {
    const place: Place = {
      id: 'pl_1',
      slug: 'albany',
      name: 'Albany',
      full_name: 'Albany, New York',
      place_type: 'town',
      parent_id: null,
      lat: 42.65,
      lng: -73.75,
      historical_names: [],
      summary: '',
    };
    const makeEv = (
      id: string,
      kind: ArchiveEvent['event_kind'],
      sources: ArchiveEvent['sources']
    ): ArchiveEvent => ({
      id,
      title: id,
      scope: 'personal',
      event_kind: kind,
      category: 'life',
      edtf_date: '1880',
      display_date: '1880',
      year: 1880,
      time_min: 1880,
      time_max: 1880,
      place_id: 'pl_1',
      summary: '',
      participants: [],
      sources,
    });
    const citedEv = makeEv('ev_cited', 'point_event', [{ source_id: 'src_census_1880', confidence: 'high' }]);
    const unverifiedEv = makeEv('ev_tree', 'point_event', [
      { source_id: 'src_unverified_tree_entry', confidence: 'low' },
    ]);
    const uncitedResEv = makeEv('ev_res', 'residence_anchor', []);
    const nearbyEv = makeEv('ev_nearby', 'point_event', []);

    expect(hasVerifiedEventCitation(null)).toBe(false);
    expect(hasVerifiedEventCitation(unverifiedEv)).toBe(false);
    expect(hasVerifiedEventCitation(uncitedResEv)).toBe(false);
    expect(hasVerifiedEventCitation(citedEv)).toBe(true);

    const makeEntry = (
      id: string,
      nearestEventId: string | null,
      activityTitle: string,
      exactYearMatch: boolean
    ): TimeSnapshot['lanes'][number]['people'][number] => ({
      person: {
        id,
        slug: id,
        full_name: id,
        given_name: id,
        surname: 'Alder',
        alt_names: [],
        sex: 'U',
        is_living: false,
        lineage_group: 'ancestor',
        birth_edtf: '1850',
        death_edtf: '1920',
        birth_year: 1850,
        death_year: 1920,
        portrait_url: null,
        event_count: 1,
        media_count: 0,
        primary_place_id: 'pl_1',
      },
      age: 30,
      place,
      tier: 'Confirmed',
      activityTitle,
      activityNote: '',
      nearestEventId,
      exactYearMatch,
    });

    const snapshot: TimeSnapshot = {
      year: 1880,
      totalAlive: 6,
      locatedCount: 5,
      unlocatedCount: 1,
      macroEvents: [],
      lanes: [
        {
          place,
          localEvents: [],
          people: [
            makeEntry('p_cited', 'ev_cited', 'Census entry', true),
            makeEntry('p_tree', 'ev_tree', 'Tree import', true),
            makeEntry('p_res_anchor', 'ev_res', 'Homestead', true),
            makeEntry('p_res_span', null, 'Residing in Albany', false),
            makeEntry('p_est', 'ev_nearby', 'Likely in Albany', false),
          ],
        },
      ],
      unlocatedPeople: [makeEntry('p_unloc', null, 'Location unrecorded', false)],
    };

    const eventsById = new Map<string, ArchiveEvent>([
      [citedEv.id, citedEv],
      [unverifiedEv.id, unverifiedEv],
      [uncitedResEv.id, uncitedResEv],
      [nearbyEv.id, nearbyEv],
    ]);
    const placesById = new Map<string, Place>([[place.id, place]]);

    const citedOnly = filterTimeSnapshotByCategory({
      snapshot,
      category: 'cited',
      era: 'all',
      eventsById,
      placesById,
      migrationEras: [],
    });
    expect(citedOnly.lanes[0]?.people.map((e) => e.person.id)).toEqual(['p_cited']);

    const residencesOnly = filterTimeSnapshotByCategory({
      snapshot,
      category: 'residence',
      era: 'all',
      eventsById,
      placesById,
      migrationEras: [],
    });
    expect(residencesOnly.lanes[0]?.people.map((e) => e.person.id)).toEqual(['p_res_anchor', 'p_res_span']);
    expect(residencesOnly.unlocatedPeople).toEqual([]);
    expect(hasVerifiedEventCitation(null)).toBe(false);
    expect(hasVerifiedEventCitation(undefined)).toBe(false);
    expect(formatUsNumber(Number.NaN)).toBe('0');
    expect(formatUsNumber(-0)).toBe('-0');
    expect(formatUsNumber(-12345)).toBe('-12,345');
    expect(formatUsNumber(12.5)).toBe('12.5');
    expect(formatCountWithUnit(1, 'place')).toBe('1\u00A0place');
    expect(formatCountWithUnit(2, 'place')).toBe('2\u00A0places');
    expect(formatArchivalProse('')).toBe('');
    expect(formatArchivalProse('33.87°S, 151.21°E')).toBe('33.87°S, 151.21°E');
  });
});
