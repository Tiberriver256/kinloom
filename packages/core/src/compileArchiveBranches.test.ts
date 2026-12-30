import { describe, expect, it } from 'vitest';
import { clonePronunciationLexiconFast, compileArchive, compileArchiveDual } from './compileArchive.js';
import { parseKinloomConfig } from './schemas/config.js';
import type { Place, RawEvent, RawPerson, SourceRecord } from './schemas/entities.js';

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

    // Blocker path (contextEvents) bypasses preparedBaseCache cleanly
    const withContext = compileArchive({
      mode: 'public',
      siteConfig,
      people,
      events,
      places,
      sources,
      kinship: [],
      contextEvents: [makeEvent('ctx_1', [], null, 1890)],
      referenceYear: 2026,
    });
    expect(withContext.bundle.events.some((e) => e.id === 'ctx_1')).toBe(true);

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
});
