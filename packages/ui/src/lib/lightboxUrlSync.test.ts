/** @vitest-environment jsdom */
import type { ArchiveBundle, ArchiveEvent, MediaCallout, MediaItem, Person } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  applyLightboxParamsToSearchParams,
  buildInitialCalloutFromUrl,
  hasSameLightboxParams,
  isMediaItemLivingLinked,
  resolveCalloutKeyFromInitialCallout,
} from './lightboxUrlSync.js';

function makePerson(overrides: Partial<Person> & { id: string; slug: string; full_name: string }): Person {
  return {
    given_name: 'Alex',
    surname: 'Garcia',
    alt_names: [],
    sex: 'U',
    birth_edtf: '1880',
    death_edtf: '1950',
    birth_year: 1880,
    death_year: 1950,
    portrait_url: null,
    event_count: 0,
    is_living: false,
    lineage_group: 'ancestor',
    primary_place_id: null,
    ...overrides,
  };
}

function makeMedia(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: 'med_1',
    kind: 'family_photo',
    file: '/media/photo.jpg',
    caption: 'Synthetic family photo',
    mime_type: 'image/jpeg',
    person_ids: [],
    ...overrides,
  };
}

function makeBundle(
  overrides: Partial<ArchiveBundle> & { build_mode?: 'public' | 'private' } = {}
): ArchiveBundle {
  const { build_mode = 'public', ...rest } = overrides;
  return {
    meta: {
      generated_at: '2026-04-01T00:00:00Z',
      build_mode,
      counts: {
        people: 0,
        living_redacted: 0,
        events: 0,
        residence_spans: 0,
        places: 0,
        sources: 0,
        media: 0,
        narratives: 0,
      },
    },
    people: [],
    places: [],
    sources: [],
    events: [],
    media: [],
    residence_spans: [],
    place_ancestors: {},
    kinship: [],
    narratives: [],
    ...rest,
  };
}

const CALLOUTS: readonly MediaCallout[] = [
  { id: 'sig-top', label: 'Signature top', bbox: [10, 20, 30, 30] as MediaCallout['bbox'] },
  { label: 'Postmark stamp', bbox: [50, 60, 65, 75] as MediaCallout['bbox'] },
];

describe('isMediaItemLivingLinked', () => {
  it('returns false when media or bundle is missing or media has no links', () => {
    const bundle = makeBundle();
    expect(isMediaItemLivingLinked(null, bundle)).toBe(false);
    expect(isMediaItemLivingLinked(undefined, bundle)).toBe(false);
    expect(isMediaItemLivingLinked(makeMedia(), null)).toBe(false);
    expect(isMediaItemLivingLinked(makeMedia(), undefined)).toBe(false);
    expect(isMediaItemLivingLinked(makeMedia(), bundle)).toBe(false);
  });

  it('detects living people, redacted placeholders, and missing person IDs by build mode', () => {
    const deceased = makePerson({ id: 'p_dec', slug: 'alex-garcia', full_name: 'Alex Garcia' });
    const living = makePerson({
      id: 'p_liv',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      is_living: true,
      death_edtf: '',
      death_year: null,
    });
    const redacted = makePerson({
      id: 'p_red',
      slug: 'living',
      full_name: 'Living',
      is_living: false,
      death_edtf: '',
      death_year: null,
    });

    const publicBundle = makeBundle({ build_mode: 'public', people: [deceased, living, redacted] });
    const privateBundle = makeBundle({ build_mode: 'private', people: [deceased, living, redacted] });

    expect(isMediaItemLivingLinked(makeMedia({ person_ids: ['p_dec'] }), publicBundle)).toBe(false);
    expect(isMediaItemLivingLinked(makeMedia({ person_ids: ['p_liv'] }), publicBundle)).toBe(true);
    expect(isMediaItemLivingLinked(makeMedia({ person_ids: ['p_red'] }), publicBundle)).toBe(true);
    expect(isMediaItemLivingLinked(makeMedia({ person_ids: ['p_missing'] }), publicBundle)).toBe(true);
    expect(isMediaItemLivingLinked(makeMedia({ person_ids: ['p_missing'] }), privateBundle)).toBe(false);
  });

  it('checks event_id participants and fails closed for missing events in public mode', () => {
    const deceased = makePerson({ id: 'p_dec', slug: 'alex-garcia', full_name: 'Alex Garcia' });
    const living = makePerson({
      id: 'p_liv',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      is_living: true,
      death_edtf: '',
      death_year: null,
    });
    const events: ArchiveEvent[] = [
      {
        id: 'ev_dec',
        scope: 'family',
        event_kind: 'point_event',
        title: 'Census Record',
        edtf_date: '1920',
        display_date: '1920',
        year: 1920,
        time_min: 1920,
        time_max: 1920,
        place_id: null,
        summary: 'Synthetic census event',
        participants: [{ person_id: 'p_dec', role: 'subject' }],
        sources: [],
      },
      {
        id: 'ev_liv',
        scope: 'family',
        event_kind: 'point_event',
        title: 'Birth Record',
        edtf_date: '1992',
        display_date: '1992',
        year: 1992,
        time_min: 1992,
        time_max: 1992,
        place_id: null,
        summary: 'Synthetic birth event',
        participants: [{ person_id: 'p_liv', role: 'subject' }],
        sources: [],
      },
      {
        id: 'ev_missing_person',
        scope: 'family',
        event_kind: 'point_event',
        title: 'Unresolved Record',
        edtf_date: '1930',
        display_date: '1930',
        year: 1930,
        time_min: 1930,
        time_max: 1930,
        place_id: null,
        summary: 'Synthetic unresolved event',
        participants: [{ person_id: 'p_ghost', role: 'subject' }],
        sources: [],
      },
    ];

    const publicBundle = makeBundle({ build_mode: 'public', people: [deceased, living], events });
    const privateBundle = makeBundle({ build_mode: 'private', people: [deceased, living], events });

    expect(isMediaItemLivingLinked(makeMedia({ event_id: 'ev_dec' }), publicBundle)).toBe(false);
    expect(isMediaItemLivingLinked(makeMedia({ event_id: 'ev_liv' }), publicBundle)).toBe(true);
    expect(isMediaItemLivingLinked(makeMedia({ event_id: 'ev_missing_person' }), publicBundle)).toBe(true);
    expect(isMediaItemLivingLinked(makeMedia({ event_id: 'ev_missing_person' }), privateBundle)).toBe(false);
    expect(isMediaItemLivingLinked(makeMedia({ event_id: 'ev_absent' }), publicBundle)).toBe(true);
    expect(isMediaItemLivingLinked(makeMedia({ event_id: 'ev_absent' }), privateBundle)).toBe(false);
  });
});

describe('buildInitialCalloutFromUrl', () => {
  it('returns undefined for empty, invalid, oversized, or unmatched callouts', () => {
    expect(buildInitialCalloutFromUrl('med_1', CALLOUTS, undefined)).toBeUndefined();
    expect(buildInitialCalloutFromUrl('med_1', CALLOUTS, null)).toBeUndefined();
    expect(buildInitialCalloutFromUrl('med_1', CALLOUTS, '   ')).toBeUndefined();
    expect(buildInitialCalloutFromUrl('med_1', CALLOUTS, 'x'.repeat(129))).toBeUndefined();
    expect(buildInitialCalloutFromUrl('med_1', undefined, 'sig-top')).toBeUndefined();
    expect(buildInitialCalloutFromUrl('med_1', [], '0')).toBeUndefined();
    expect(buildInitialCalloutFromUrl('med_1', CALLOUTS, 'nonexistent')).toBeUndefined();
  });

  it('resolves callout by sanitized id and by index fallback', () => {
    expect(buildInitialCalloutFromUrl('med_1', CALLOUTS, '  sig-\ntop  ')).toEqual({
      key: 'med_1:url:sig-top',
      calloutIndex: 0,
      calloutId: 'sig-top',
    });

    const byIndex = buildInitialCalloutFromUrl('med_1', CALLOUTS, '1');
    expect(byIndex).toEqual({
      key: 'med_1:url:1',
      calloutIndex: 1,
    });
    expect(byIndex && 'calloutId' in byIndex).toBe(false);
  });
});

describe('resolveCalloutKeyFromInitialCallout', () => {
  it('handles undefined, calloutId, calloutIndex matches, out-of-bounds index, and empty objects', () => {
    expect(resolveCalloutKeyFromInitialCallout(CALLOUTS, undefined)).toBeNull();
    expect(resolveCalloutKeyFromInitialCallout(CALLOUTS, { key: 'k', calloutId: ' sig-top ' })).toBe(
      'sig-top'
    );
    expect(resolveCalloutKeyFromInitialCallout(CALLOUTS, { key: 'k', calloutId: '   ' })).toBeNull();
    expect(resolveCalloutKeyFromInitialCallout(CALLOUTS, { key: 'k', calloutIndex: 0 })).toBe('sig-top');
    expect(resolveCalloutKeyFromInitialCallout(CALLOUTS, { key: 'k', calloutIndex: 1 })).toBe('1');
    expect(resolveCalloutKeyFromInitialCallout(CALLOUTS, { key: 'k', calloutIndex: 9 })).toBe('9');
    expect(resolveCalloutKeyFromInitialCallout(undefined, { key: 'k', calloutIndex: 2 })).toBe('2');
    expect(resolveCalloutKeyFromInitialCallout(CALLOUTS, { key: 'k', calloutIndex: -1 })).toBeNull();
    expect(resolveCalloutKeyFromInitialCallout(CALLOUTS, { key: 'k' })).toBeNull();
  });
});

describe('applyLightboxParamsToSearchParams and hasSameLightboxParams', () => {
  it('updates item and callout without mutating input and preserves unrelated params', () => {
    const initial = new URLSearchParams('tab=media&page=2&item=old&callout=old-c');
    const updated = applyLightboxParamsToSearchParams(initial, '  med_\n2 ', ' sig-top ');
    expect(initial.get('item')).toBe('old');
    expect(updated.get('tab')).toBe('media');
    expect(updated.get('page')).toBe('2');
    expect(updated.get('item')).toBe('med_2');
    expect(updated.get('callout')).toBe('sig-top');

    const clearedCallout = applyLightboxParamsToSearchParams(updated, 'med_2', '   ');
    expect(clearedCallout.get('item')).toBe('med_2');
    expect(clearedCallout.has('callout')).toBe(false);

    const clearedBoth = applyLightboxParamsToSearchParams(updated, '', 'sig-top');
    expect(clearedBoth.has('item')).toBe(false);
    expect(clearedBoth.has('callout')).toBe(false);
    expect(clearedBoth.get('tab')).toBe('media');

    const oversizedItem = applyLightboxParamsToSearchParams(updated, 'a'.repeat(129), 'sig-top');
    expect(oversizedItem.has('item')).toBe(false);
    expect(oversizedItem.has('callout')).toBe(false);
  });

  it('compares current params accurately including sanitized and missing values', () => {
    const empty = new URLSearchParams('tab=media');
    expect(hasSameLightboxParams(empty, null, null)).toBe(true);
    expect(hasSameLightboxParams(empty, '', 'sig-top')).toBe(true);
    expect(hasSameLightboxParams(empty, 'med_1', null)).toBe(false);

    const withBoth = new URLSearchParams('item=med_1&callout=sig-top');
    expect(hasSameLightboxParams(withBoth, ' med_1 ', 'sig-top')).toBe(true);
    expect(hasSameLightboxParams(withBoth, 'med_1', 'other')).toBe(false);
    expect(hasSameLightboxParams(withBoth, 'med_2', 'sig-top')).toBe(false);

    const itemOnly = new URLSearchParams('item=med_1');
    expect(hasSameLightboxParams(itemOnly, 'med_1', null)).toBe(true);
    expect(hasSameLightboxParams(itemOnly, 'med_1', '   ')).toBe(true);
    expect(hasSameLightboxParams(itemOnly, 'med_1', 'sig-top')).toBe(false);
  });
});
