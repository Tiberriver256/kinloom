import { describe, expect, it } from 'vitest';
import { parseKinloomConfig } from '../schemas/config.js';
import type { ArchiveBundle, ArchiveEvent, KinshipEdge, Person, Place } from '../schemas/entities.js';
import { deriveKinshipEdgeId } from '../schemas/pureHelpers.js';
import {
  arraysEqualStrings,
  attachBundleIndexMemo,
  createPatchWorkingState,
  resolveEffectivePrimarySource,
  setTombstone,
  updateUncitedKey,
} from './patchState.js';

function makePerson(id: string, fullName: string, isLiving = false): Person {
  const [given = fullName, surname = 'Alder'] = fullName.split(' ');
  return {
    id,
    slug: id,
    full_name: fullName,
    given_name: given,
    surname,
    alt_names: [],
    sex: 'U',
    is_living: isLiving,
    lineage_group: 'ancestor',
    birth_edtf: isLiving ? '1994' : '1850',
    death_edtf: isLiving ? '' : '1920',
    portrait_url: null,
    birth_year: isLiving ? 1994 : 1850,
    death_year: isLiving ? null : 1920,
    event_count: 0,
    primary_place_id: null,
  };
}

function makeEvent(id: string, year: number, participantIds: readonly string[]): ArchiveEvent {
  return {
    id,
    title: `Event ${id}`,
    scope: 'personal',
    event_kind: 'point_event',
    edtf_date: String(year),
    display_date: String(year),
    year,
    time_min: year * 1000,
    time_max: year * 1000,
    place_id: null,
    summary: 'Summary.',
    severity_rank: 0,
    participants: participantIds.map((person_id) => ({ person_id, role: 'principal' })),
    sources: [],
  };
}

function makePlace(id: string): Place {
  return {
    id,
    slug: id,
    name: id,
    full_name: `${id}, Ohio`,
    place_type: 'town',
    parent_id: null,
    lat: 40.0,
    lng: -82.5,
  };
}

function makeBundle(overrides: Partial<ArchiveBundle> = {}): ArchiveBundle {
  return {
    meta: {
      build_mode: 'public',
      generated_at: 'not-an-iso-timestamp',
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

describe('patchState working state, COW indexes, event-person sync, and collection finalization', () => {
  const siteConfig = parseKinloomConfig({
    site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_PATCH_STATE' },
  });

  it('handles referenceYear fallback, livingNames filtering, private vs public living patterns, and helper utilities', () => {
    const bundle = makeBundle({
      people: [makePerson('p_dec', 'Sidney Jones', false), makePerson('p_liv', 'Alex Garcia', true)],
    });
    // Private mode returns null patterns
    const privState = createPatchWorkingState(bundle, siteConfig, 'private', {
      livingNames: ['  ', 'Living', 'Alex Garcia'],
    });
    expect(privState.getLivingPattern()).toBeNull();
    expect(privState.getUnlinkedLivingPattern()).toBeNull();
    expect(privState.media).toEqual([]);

    // Public mode computes, caches, and shares pattern on unmutated bundle memo
    const pubState = createPatchWorkingState(bundle, siteConfig, 'public');
    const unlinked1 = pubState.getUnlinkedLivingPattern();
    const unlinked2 = pubState.getUnlinkedLivingPattern();
    expect(unlinked1).not.toBeNull();
    expect(unlinked1).toBe(unlinked2);
    expect(pubState.getLivingPattern()).toBe(unlinked1);

    const memo = pubState.buildDerivedMemo();
    attachBundleIndexMemo(bundle, memo);
    expect(memo.publicLivingPatternComputed).toBe(true);

    // arraysEqualStrings
    const arr = ['a', 'b'];
    expect(arraysEqualStrings(arr, arr)).toBe(true);
    expect(arraysEqualStrings(undefined, ['a'])).toBe(false);
    expect(arraysEqualStrings(['a'], ['a', 'b'])).toBe(false);
    expect(arraysEqualStrings(['a', 'b'], ['a', 'c'])).toBe(false);
    expect(arraysEqualStrings(['a', 'b'], ['a', 'b'])).toBe(true);

    // updateUncitedKey
    updateUncitedKey(pubState, 'kinship_edge', 'k1', false, false);
    expect(pubState.hasUncitedChanges()).toBe(false);
    updateUncitedKey(pubState, 'person', 'p_dec', false, false);
    expect(pubState.hasUncitedChanges()).toBe(true);
    // Repeated add is idempotent
    updateUncitedKey(pubState, 'person', 'p_dec', false, false);
    expect(pubState.getUncitedKeys().has('person:p_dec')).toBe(true);
    updateUncitedKey(pubState, 'person', 'p_dec', true, false);
    expect(pubState.getUncitedKeys().has('person:p_dec')).toBe(false);

    // resolveEffectivePrimarySource
    const entityNoField: { has_primary_source?: boolean | undefined } = {};
    expect(resolveEffectivePrimarySource(entityNoField, undefined)).toBeUndefined();
    expect(resolveEffectivePrimarySource(entityNoField, false)).toBe(false);
    expect(entityNoField.has_primary_source).toBe(false);
    expect(resolveEffectivePrimarySource({ has_primary_source: true }, false)).toBe(true);
  });

  it('maintains eventsByPersonId across 0/1/2/3+ duplicate participants, sync updates, removals, and dirty sorting', () => {
    const e0 = makeEvent('e0', 1850, []);
    const e1 = makeEvent('e1', 1860, ['p1']);
    const e2Same = makeEvent('e2', 1870, ['p1', 'p1']);
    const e2Diff = makeEvent('e3', 1880, ['p1', 'p2']);
    const e3Dup = makeEvent('e4', 1890, ['p1', 'p2', 'p1', 'p3']);

    const bundle = makeBundle({
      people: [
        makePerson('p1', 'Arthur Alder'),
        makePerson('p2', 'Clara Alder'),
        makePerson('p3', 'Sidney Jones'),
      ],
      events: [e0, e1, e2Same, e2Diff, e3Dup],
    });
    const state = createPatchWorkingState(bundle, siteConfig, 'private');

    // Sync before index is built is a clean no-op
    state.syncEventInPersonIndex(e1, e1, false);
    expect(state.hasWarmEventsByPersonId()).toBe(false);
    expect(state.canWarmBaseEventsByPersonId()).toBe(true);

    const byPerson = state.ensureEventsByPersonId();
    expect(byPerson.get('p1')?.map((e) => e.id)).toEqual(['e1', 'e2', 'e3', 'e4']);
    expect(byPerson.get('p2')?.map((e) => e.id)).toEqual(['e3', 'e4']);
    expect(byPerson.get('p3')?.map((e) => e.id)).toEqual(['e4']);

    // No-participant sync no-op
    state.syncEventInPersonIndex(e0, makeEvent('e0', 1851, []), true);

    // Single-participant fast path: in-place replace with sortOrderChanged + missing-entry push + new-person bucket
    const e1Updated = makeEvent('e1', 1920, ['p1']);
    state.syncEventInPersonIndex(e1, e1Updated, true);
    state.syncEventInPersonIndex(
      makeEvent('e_ghost', 1855, ['p1']),
      makeEvent('e_ghost', 1855, ['p1']),
      false
    );
    state.syncEventInPersonIndex(makeEvent('e_newp', 1855, ['p4']), makeEvent('e_newp', 1855, ['p4']), false);

    // Multi-participant update: replace existing, remove p3 (deletes empty list), add p5
    const e4Updated = makeEvent('e4', 1840, ['p1', 'p2', 'p5']);
    state.syncEventInPersonIndex(e3Dup, e4Updated, true);
    // Multi-participant with missing entry in existing person list and missing list for person
    state.syncEventInPersonIndex(
      makeEvent('e_missing_multi', 1845, ['p1', 'p6']),
      makeEvent('e_missing_multi', 1845, ['p1', 'p6']),
      false
    );

    const flushed = state.ensureEventsByPersonId();
    expect(flushed.has('p3')).toBe(false);
    expect(flushed.get('p4')?.map((e) => e.id)).toEqual(['e_newp']);
    expect(flushed.get('p5')?.map((e) => e.id)).toEqual(['e4']);
    expect(flushed.get('p6')?.map((e) => e.id)).toEqual(['e_missing_multi']);
    // p1 list sorted by year after flushDirtyPersonEventOrders
    expect(flushed.get('p1')?.[0]?.id).toBe('e4');
  });

  it('compacts COW kinship index at threshold >= 256 and finalizes dirty-order and deleted collections across all paths', () => {
    const baseEdge: KinshipEdge = { from: 'p1', to: 'p2', relation: 'parent' };
    const baseEdgeId = deriveKinshipEdgeId(baseEdge);
    const bundle = makeBundle({
      people: [makePerson('p1', 'Arthur Alder'), makePerson('p2', 'Clara Alder')],
      events: [makeEvent('e1', 1850, ['p1']), makeEvent('e2', 1860, ['p1']), makeEvent('e3', 1870, ['p1'])],
      places: [makePlace('pl1'), makePlace('pl2')],
      sources: [{ id: 's1', citation: 'C1', source_type: 'census' }],
      kinship: [baseEdge],
      media: [{ id: 'm1', kind: 'portrait', file: '/media/a.jpg', caption: 'A' }],
      narratives: [
        {
          id: 'n1',
          slug: 'n1',
          title: 'N1',
          body_md: 'B',
          person_ids: [],
          place_ids: [],
          event_ids: [],
          source_ids: [],
        },
      ],
    });

    // 1) COW kinship delta compaction (>= 256 entries) + COW_DELETED lookup + delta-only delete
    const kinState = createPatchWorkingState(bundle, siteConfig, 'private');
    expect(kinState.getKinshipIndex(baseEdgeId)).toBe(0);
    kinState.deleteKinshipIndex(baseEdgeId);
    expect(kinState.getKinshipIndex(baseEdgeId)).toBeUndefined();
    kinState.setKinshipIndex('temp_only', 99);
    kinState.deleteKinshipIndex('temp_only');
    for (let i = 0; i < 260; i += 1) {
      kinState.setKinshipIndex(`edge_${i}`, i + 1);
    }
    const derivedKinMemo = kinState.buildDerivedMemo();
    expect(derivedKinMemo.kinshipIdxById?.delta).toBeNull();
    expect(derivedKinMemo.kinshipIdxById?.base.has(baseEdgeId)).toBe(false);
    expect(derivedKinMemo.kinshipIdxById?.base.get('edge_259')).toBe(260);

    // 2) Finalize with dirtyOrderEventIds.size * 2 > events.length AND eventsHasDeletions
    const heavyDirtyState = createPatchWorkingState(bundle, siteConfig, 'private');
    const evs1 = heavyDirtyState.ensureMutableEvents();
    setTombstone(evs1, 0);
    heavyDirtyState.eventsHasDeletions = true;
    evs1[1] = makeEvent('e2', 1900, ['p1']);
    evs1[2] = makeEvent('e3', 1840, ['p1']);
    heavyDirtyState.dirtyOrderEventIds.add('e2');
    heavyDirtyState.dirtyOrderEventIds.add('e3');
    heavyDirtyState.finalizeCollections();
    expect(heavyDirtyState.getFinalCollections().events.map((e) => e.id)).toEqual(['e3', 'e2']);

    // 3) Finalize with small dirtyOrderEventIds WITHOUT warm eventsIdxById (linear scan merge path)
    const linearMergeState = createPatchWorkingState(bundle, siteConfig, 'private');
    const evs2 = linearMergeState.ensureMutableEvents();
    evs2[2] = makeEvent('e3', 1820, ['p1']);
    linearMergeState.dirtyOrderEventIds.add('e3');
    linearMergeState.finalizeCollections();
    expect(linearMergeState.getFinalCollections().events.map((e) => e.id)).toEqual(['e3', 'e1', 'e2']);

    // 4) Finalize with eventsHasDeletions WITH warm uncloned eventsIdxById (in-place compaction + index remap)
    const compactWarmState = createPatchWorkingState(bundle, siteConfig, 'private');
    expect(compactWarmState.ensureEventsIndex(false).get('e3')).toBe(2);
    const evs3 = compactWarmState.ensureMutableEvents();
    setTombstone(evs3, 0);
    compactWarmState.eventsHasDeletions = true;
    compactWarmState.finalizeCollections();
    expect(compactWarmState.getFinalCollections().events.map((e) => e.id)).toEqual(['e2', 'e3']);
    expect(compactWarmState.ensureEventsIndex(false).get('e3')).toBe(1);

    // 5) Finalize with eventsHasDeletions WITHOUT eventsIdxById + deletions in all other collections
    const compactColdState = createPatchWorkingState(bundle, siteConfig, 'private');
    setTombstone(compactColdState.ensureMutableEvents(), 1);
    compactColdState.eventsHasDeletions = true;
    setTombstone(compactColdState.ensureMutablePeople(), 0);
    compactColdState.peopleHasDeletions = true;
    setTombstone(compactColdState.ensureMutablePlaces(), 0);
    compactColdState.placesHasDeletions = true;
    setTombstone(compactColdState.ensureMutableSources(), 0);
    compactColdState.sourcesHasDeletions = true;
    setTombstone(compactColdState.ensureMutableKinship(), 0);
    compactColdState.kinshipHasDeletions = true;
    setTombstone(compactColdState.ensureMutableMedia(), 0);
    compactColdState.mediaHasDeletions = true;
    setTombstone(compactColdState.ensureMutableNarratives(), 0);
    compactColdState.narrativesHasDeletions = true;
    compactColdState.finalizeCollections();
    const finalCols = compactColdState.getFinalCollections();
    expect(finalCols.events.map((e) => e.id)).toEqual(['e1', 'e3']);
    expect(finalCols.people.map((p) => p.id)).toEqual(['p2']);
    expect(finalCols.places.map((p) => p.id)).toEqual(['pl2']);
    expect(finalCols.sources).toEqual([]);
    expect(finalCols.kinship).toEqual([]);
    expect(finalCols.media).toEqual([]);
    expect(finalCols.narratives).toEqual([]);
  });
});
