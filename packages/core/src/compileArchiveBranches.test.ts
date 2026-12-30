import { describe, expect, it } from 'vitest';
import { aggregatePersonEventsAndSpans } from './compile/personEventAggregation.js';
import { getOrBuildPreparedBaseArchive, resolveEffectivePrivacy } from './compile/preparedBaseCache.js';
import { cloneArchiveEvent, cloneEvent, cloneNarrative } from './compile/snapshot.js';
import {
  buildTimedEvent,
  clonePronunciationLexiconFast,
  compileArchive,
  compileArchiveDual,
  extractCollectionsFromEntityRows,
} from './compileArchive.js';
import { asRevisionId } from './contracts.js';
import { parseKinloomConfig } from './schemas/config.js';
import type {
  ArchiveEvent,
  Narrative,
  Place,
  RawEvent,
  RawPerson,
  SourceRecord,
} from './schemas/entities.js';

function makePerson(id: string, fullName: string, isLiving = false): RawPerson {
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

function makeEvent(id: string, personIds: readonly string[], placeId: string | null, year: number): RawEvent {
  return {
    id,
    title: `Event ${id}`,
    scope: 'personal',
    event_kind: 'residence_anchor',
    category: 'residence',
    edtf_date: String(year),
    place_id: placeId,
    summary: `Summary ${id}`,
    participants: personIds.map((person_id) => ({ person_id, role: 'resident' })),
    sources: [],
  };
}

describe('compileArchive fast paths, primary-place voting, lexicon clone, and dual-mode compilation', () => {
  it('resolves primary_place_id across 1, 2, 3, 4 (all tie shapes), and 5+ event places', () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_COMPILE_BRANCHES' },
    });
    const places = ['pl_a', 'pl_b', 'pl_c', 'pl_d', 'pl_e'].map(makePlace);
    const people = [
      makePerson('p_3_bc', 'Alice Alder'), // [a, b, b] -> b
      makePerson('p_4_ab', 'Ben Alder'), // [a, a, b, c] -> a
      makePerson('p_4_cb', 'Clara Alder'), // [a, b, b, c] -> b
      makePerson('p_4_dc', 'David Alder'), // [a, b, c, c] -> c
      makePerson('p_4_dist', 'Eve Alder'), // [a, b, c, d] -> a
      makePerson('p_5_many', 'Frank Alder'), // [a, b, c, d, c] -> c
      makePerson('p_liv1', 'Alex Garcia', true),
      makePerson('p_liv2', 'Taylor Garcia', true),
    ];
    const events: RawEvent[] = [
      // 3 places: b === c && a !== b
      makeEvent('e_3_1', ['p_3_bc'], 'pl_a', 1860),
      makeEvent('e_3_2', ['p_3_bc'], 'pl_b', 1870),
      makeEvent('e_3_3', ['p_3_bc'], 'pl_b', 1880),
      // 4 places: a === b
      makeEvent('e_4ab_1', ['p_4_ab'], 'pl_a', 1860),
      makeEvent('e_4ab_2', ['p_4_ab'], 'pl_a', 1865),
      makeEvent('e_4ab_3', ['p_4_ab'], 'pl_b', 1870),
      makeEvent('e_4ab_4', ['p_4_ab'], 'pl_c', 1875),
      // 4 places: c === b
      makeEvent('e_4cb_1', ['p_4_cb'], 'pl_a', 1860),
      makeEvent('e_4cb_2', ['p_4_cb'], 'pl_b', 1865),
      makeEvent('e_4cb_3', ['p_4_cb'], 'pl_b', 1870),
      makeEvent('e_4cb_4', ['p_4_cb'], 'pl_c', 1875),
      // 4 places: d === c
      makeEvent('e_4dc_1', ['p_4_dc'], 'pl_a', 1860),
      makeEvent('e_4dc_2', ['p_4_dc'], 'pl_b', 1865),
      makeEvent('e_4dc_3', ['p_4_dc'], 'pl_c', 1870),
      makeEvent('e_4dc_4', ['p_4_dc'], 'pl_c', 1875),
      // 4 places: all distinct
      makeEvent('e_4d_1', ['p_4_dist'], 'pl_a', 1860),
      makeEvent('e_4d_2', ['p_4_dist'], 'pl_b', 1865),
      makeEvent('e_4d_3', ['p_4_dist'], 'pl_c', 1870),
      makeEvent('e_4d_4', ['p_4_dist'], 'pl_d', 1875),
      // 5 places: Map voting
      makeEvent('e_5_1', ['p_5_many'], 'pl_a', 1860),
      makeEvent('e_5_2', ['p_5_many'], 'pl_b', 1865),
      makeEvent('e_5_3', ['p_5_many'], 'pl_c', 1870),
      makeEvent('e_5_4', ['p_5_many'], 'pl_d', 1875),
      makeEvent('e_5_5', ['p_5_many'], 'pl_c', 1880),
      // Events with 0, 1 living, 2 all-living, and mixed participants
      makeEvent('e_empty_pts', [], 'pl_a', 1880),
      makeEvent('e_1_liv', ['p_liv1'], 'pl_a', 2005),
      makeEvent('e_2_liv', ['p_liv1', 'p_liv2'], 'pl_a', 2010),
      makeEvent('e_mixed', ['p_liv1', 'p_3_bc'], 'pl_a', 2000),
    ];
    const sources: SourceRecord[] = [{ id: 'src_1', citation: '1880 Census', source_type: 'census' }];

    // Dual-mode compilation without blockers (exercises shared prepared base + WeakMap cache)
    const dual1 = compileArchiveDual({
      siteConfig,
      people,
      events,
      places,
      sources,
      kinship: [],
      referenceYear: 2026,
      generatedAt: '2026-06-15T00:00:00Z',
    });
    // Second run with same immutable arrays hits preparedBaseCache
    const dual2 = compileArchiveDual({
      siteConfig,
      people,
      events,
      places,
      sources,
      kinship: [],
      referenceYear: 2026,
      generatedAt: '2026-06-15T00:00:00Z',
    });

    const byId = new Map(dual1.privateResult.bundle.people.map((p) => [p.id, p]));
    expect(byId.get('p_3_bc')?.primary_place_id).toBe('pl_b');
    expect(byId.get('p_4_ab')?.primary_place_id).toBe('pl_a');
    expect(byId.get('p_4_cb')?.primary_place_id).toBe('pl_b');
    expect(byId.get('p_4_dc')?.primary_place_id).toBe('pl_c');
    expect(byId.get('p_4_dist')?.primary_place_id).toBe('pl_a');
    expect(byId.get('p_5_many')?.primary_place_id).toBe('pl_c');

    // Public mode drops all-living events (e_1_liv and e_2_liv) while keeping e_empty_pts and e_mixed
    const pubEvIds = new Set(dual1.publicResult.bundle.events.map((e) => e.id));
    expect(pubEvIds.has('e_1_liv')).toBe(false);
    expect(pubEvIds.has('e_2_liv')).toBe(false);
    expect(pubEvIds.has('e_empty_pts')).toBe(true);
    expect(pubEvIds.has('e_mixed')).toBe(true);
    expect(dual2.publicResult.bundle.meta.counts).toEqual(dual1.publicResult.bundle.meta.counts);

    // Blocker path (contextEvents + contextSources) exercises both compileArchive and compileArchiveDual fallback
    const contextSource: SourceRecord = {
      id: 'src_ctx',
      citation: 'County Gazetteer',
      source_type: 'other',
    };
    const withContext = compileArchive({
      mode: 'public',
      siteConfig,
      people,
      events,
      places,
      sources,
      kinship: [],
      contextEvents: [makeEvent('ctx_1', [], null, 1890)],
      contextSources: [contextSource],
      referenceYear: 2026,
    });
    expect(withContext.bundle.events.some((e) => e.id === 'ctx_1')).toBe(true);
    expect(withContext.bundle.sources.some((s) => s.id === 'src_ctx')).toBe(true);

    const dualBlocked = compileArchiveDual({
      siteConfig,
      people,
      events,
      places,
      sources,
      kinship: [],
      contextEvents: [makeEvent('ctx_dual', [], null, 1892)],
      contextSources: [contextSource],
      referenceYear: 2026,
      generatedAt: '2026-06-15T00:00:00Z',
    });
    expect(dualBlocked.privateResult.bundle.events.some((e) => e.id === 'ctx_dual')).toBe(true);
    expect(dualBlocked.publicResult.bundle.events.some((e) => e.id === 'ctx_dual')).toBe(true);

    // clonePronunciationLexiconFast clones both flat and nested variants/match_full_name_contains entries
    const clonedLex = clonePronunciationLexiconFast({
      alder: { phonetic: 'AL-der' },
      mercer: {
        phonetic: 'MUR-ser',
        match_full_name_contains: ['Mercer'],
        variants: [{ label: 'Regional', phonetic: 'MER-ser' }],
      },
    });
    expect(clonedLex['alder']?.phonetic).toBe('AL-der');
    expect(clonedLex['mercer']?.variants?.[0]?.label).toBe('Regional');
  });

  it('reuses preparedBaseCache entries and resolves effective privacy reference year fallbacks', () => {
    const events: RawEvent[] = [makeEvent('e_cache', ['p_1'], 'pl_a', 1875)];
    const placesA: Place[] = [makePlace('pl_a')];
    const placesB: Place[] = [makePlace('pl_b')];
    const sourcesA: SourceRecord[] = [{ id: 's_a', citation: 'Source A', source_type: 'census' }];
    const sourcesB: SourceRecord[] = [{ id: 's_b', citation: 'Source B', source_type: 'census' }];

    const first = getOrBuildPreparedBaseArchive(events, placesA, sourcesA);
    const hitSame = getOrBuildPreparedBaseArchive(events, placesA, sourcesA);
    const missDifferentSources = getOrBuildPreparedBaseArchive(events, placesA, sourcesB);
    const missDifferentPlaces = getOrBuildPreparedBaseArchive(events, placesB, sourcesA);

    expect(hitSame).toBe(first);
    expect(missDifferentSources).not.toBe(first);
    expect(missDifferentSources.cleanedSources[0]?.id).toBe('s_b');
    expect(missDifferentPlaces).not.toBe(first);
    expect(missDifferentPlaces.placeAncestors['pl_b']).toEqual(['pl_b']);

    const cfgDefault = parseKinloomConfig({
      site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_PRIV_FALLBACK' },
    });
    const fromCurrentClock = resolveEffectivePrivacy(cfgDefault, 'not-an-iso-date');
    expect(fromCurrentClock.effectiveReferenceYear).toBe(new Date().getUTCFullYear());
    expect(fromCurrentClock.privacy.referenceYear).toBe(fromCurrentClock.effectiveReferenceYear);

    const fromGeneratedAt = resolveEffectivePrivacy(cfgDefault, '2024-03-10T00:00:00Z');
    expect(fromGeneratedAt.effectiveReferenceYear).toBe(2024);
  });

  it('aggregates multi-place ties, duplicate/unknown participants, living spans, and mixed anchors', () => {
    const places = ['pl_a', 'pl_b', 'pl_c', 'pl_d'].map(makePlace);
    const placesById = new Map(places.map((pl) => [pl.id, pl]));
    const people = [
      makePerson('p_4_ca', 'Cora Alder'), // [a, b, a, c] -> a (c === a)
      makePerson('p_4_db', 'Dale Alder'), // [a, b, c, b] -> b (d === b)
      makePerson('p_multi', 'Mina Alder'),
      makePerson('p_liv', 'Sidney Jones', true),
    ];

    const placeAncestors: Record<string, string[]> = {
      pl_a: ['pl_a'],
      pl_b: ['pl_b'],
      pl_c: ['pl_c'],
      pl_d: ['pl_d'],
    };
    const toTimed = (ev: RawEvent): ArchiveEvent => buildTimedEvent(ev, placeAncestors);

    const sortedEvents: ArchiveEvent[] = [
      // 4 places: c === a
      toTimed(makeEvent('e_ca_1', ['p_4_ca'], 'pl_a', 1860)),
      toTimed(makeEvent('e_ca_2', ['p_4_ca'], 'pl_b', 1862)),
      toTimed(makeEvent('e_ca_3', ['p_4_ca'], 'pl_a', 1864)),
      toTimed(makeEvent('e_ca_4', ['p_4_ca'], 'pl_c', 1866)),
      // 4 places: d === b
      toTimed(makeEvent('e_db_1', ['p_4_db'], 'pl_a', 1860)),
      toTimed(makeEvent('e_db_2', ['p_4_db'], 'pl_b', 1862)),
      toTimed(makeEvent('e_db_3', ['p_4_db'], 'pl_c', 1864)),
      toTimed(makeEvent('e_db_4', ['p_4_db'], 'pl_b', 1866)),
      // 2-participant duplicate id and unknown first participant
      toTimed(makeEvent('e_dup2', ['p_multi', 'p_multi'], 'pl_a', 1870)),
      toTimed(makeEvent('e_unk2', ['p_missing', 'p_multi'], 'pl_b', 1875)),
      // 3+-participant event with duplicate + unknown + living+deceased mixed anchor
      toTimed(makeEvent('e_mix3', ['p_multi', 'p_multi', 'p_missing', 'p_liv'], 'pl_c', 2000)),
      // Living single-participant anchor in same place 5 years later
      toTimed(makeEvent('e_liv1', ['p_liv'], 'pl_c', 2005)),
    ];

    let canShareFlag: boolean | undefined;
    const result = aggregatePersonEventsAndSpans({
      redactedRawPeople: people,
      sortedEvents,
      placesById,
      rawPlaces: places,
      livingIds: new Set(['p_liv']),
      includeLivingSpans: true,
      preBirthYears: null,
      preDeathYears: null,
      onComputedPrivateSpans: (_spans, canShare) => {
        canShareFlag = canShare;
      },
    });

    expect(result.peopleById.get('p_4_ca')?.primary_place_id).toBe('pl_a');
    expect(result.peopleById.get('p_4_db')?.primary_place_id).toBe('pl_b');
    expect(result.peopleById.get('p_multi')?.event_count).toBe(3);
    expect(result.peopleById.get('p_multi')?.birth_year).toBe(1850);
    expect(result.peopleById.get('p_liv')?.event_count).toBe(2);
    expect(result.residenceSpans.some((s) => s.person_id === 'p_liv')).toBe(true);
    expect(canShareFlag).toBe(false);
  });

  it('clones rich event fields, archive event ancestor lengths, narrative extensions, and row primary-source flags', () => {
    const richRaw: RawEvent = {
      id: 'ev_rich',
      title: 'Homestead Survey',
      scope: 'personal',
      event_kind: 'residence_anchor',
      category: 'residence',
      edtf_date: '1882-05',
      place_id: 'pl_a',
      place_precision: 'town',
      severity_rank: 2,
      summary: 'Survey record',
      participants: [
        { person_id: 'p_1', role: 'resident' },
        { person_id: 'p_2', role: 'witness' },
      ],
      sources: [
        {
          source_id: 'src_1',
          confidence: 'high',
          claimed_date: '1882-05-01',
        },
        {
          source_id: 'src_2',
          confidence: 'medium',
          citation_detail: 'Vol. 4, p. 12',
          scan_url: '/media/scan.jpg',
          scan_title: 'Survey Scan',
        },
      ],
      has_primary_source: true,
      alternate_dates: [{ edtf_date: '1882-06', source_id: 'src_2', note: 'Clerk note' }],
      alternate_places: [
        { place_name: 'Ohio', place_id: 'pl_b', source_id: 'src_2', note: 'Boundary shift' },
      ],
      fact_conflicts: [{ claim: 'Month differs', source_id: 'src_2', note: 'Clerk vs family Bible' }],
      weather_metrics: { temp_f: 64 },
      source_url: 'https://archive.example.com/survey',
      photo_url: '/media/survey.jpg',
      photo_placeholder_caption: 'Survey plat',
      extensions: { custom: { flag: true } },
    };

    const clonedRaw = cloneEvent(richRaw);
    expect(clonedRaw).toEqual(richRaw);
    expect(clonedRaw).not.toBe(richRaw);
    expect(clonedRaw.sources[0]?.citation_detail).toBeUndefined();
    expect(clonedRaw.sources[1]?.scan_title).toBe('Survey Scan');

    // Minimal fast-path RawEvent and ArchiveEvent across ancestor lengths 0, 1, 2, 3, 4, 5
    const minimalRaw: RawEvent = {
      id: 'ev_min',
      title: 'Minimal',
      scope: 'personal',
      event_kind: 'point_event',
      category: 'other',
      edtf_date: '1890',
      place_id: null,
      summary: '',
      participants: [{ person_id: 'p_1', role: 'subject' }],
      sources: [{ source_id: 'src_1', confidence: 'high' }],
      has_primary_source: false,
    };
    expect(cloneEvent(minimalRaw)).toEqual(minimalRaw);

    for (const anc of [
      [],
      ['p1'],
      ['p1', 'p2'],
      ['p1', 'p2', 'p3'],
      ['p1', 'p2', 'p3', 'p4'],
      ['p1', 'p2', 'p3', 'p4', 'p5'],
    ]) {
      const ae: ArchiveEvent = {
        ...minimalRaw,
        time_min: 18900101,
        time_max: 18901231,
        display_date: '1890',
        year: 1890,
        place_ancestors: anc,
      };
      const clonedAe = cloneArchiveEvent(ae);
      expect(clonedAe.place_ancestors).toEqual(anc);
      expect(clonedAe.place_ancestors).not.toBe(anc);
    }

    const richAe: ArchiveEvent = {
      ...richRaw,
      time_min: 18820501,
      time_max: 18820531,
      display_date: 'May 1882',
      year: 1882,
      place_ancestors: ['pl_a', 'pl_county'],
    };
    const clonedRichAe = cloneArchiveEvent(richAe);
    expect(clonedRichAe).toEqual(richAe);
    expect(clonedRichAe.weather_metrics).not.toBe(richAe.weather_metrics);
    expect(clonedRichAe.extensions).not.toBe(richAe.extensions);

    // cloneNarrative with extensions
    const narrative: Narrative = {
      id: 'nar_1',
      slug: 'homestead-notes',
      title: 'Homestead Notes',
      kind: 'biography',
      summary: 'Notes',
      body_md: 'Text',
      person_ids: ['p_1'],
      place_ids: ['pl_a'],
      event_ids: ['ev_rich'],
      source_ids: ['src_1'],
      extensions: { editorial: { reviewed: true } },
    };
    const clonedNar = cloneNarrative(narrative);
    expect(clonedNar).toEqual(narrative);
    expect(clonedNar.extensions).not.toBe(narrative.extensions);

    // extractCollectionsFromEntityRows preserves explicit payload has_primary_source: true even when row flag is false
    const extracted = extractCollectionsFromEntityRows([
      {
        entity_type: 'source',
        entity_id: 'src_explicit',
        slug: 'src-explicit',
        current_revision_id: asRevisionId(1),
        data: {
          id: 'src_explicit',
          citation: 'Explicit Source',
          source_type: 'census',
          has_primary_source: true,
        },
        has_primary_source: false,
        deleted_at: null,
        updated_at: '2026-01-01T00:00:00Z',
      },
    ]);
    expect(extracted.sources[0]?.has_primary_source).toBe(true);
  });
});
