import type { ArchiveBundle, ArchiveEvent, Person, Place, SourceRecord } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  buildTreeColorOverlay,
  buildTreeResearchCluesOverlay,
  getTreeColorModeLabel,
  normalizeOriginLabel,
  resolvePersonResearchClueBadge,
} from './treeColorOverlays.js';

function makePerson(overrides: Partial<Person> & Pick<Person, 'id' | 'slug' | 'full_name'>): Person {
  const parts = overrides.full_name.split(/\s+/);
  return {
    given_name: parts[0] ?? overrides.full_name,
    surname: parts.at(-1) ?? '',
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'ancestor',
    branch: 'main',
    birth_edtf: '1850',
    death_edtf: '1920',
    birth_year: 1850,
    death_year: 1920,
    portrait_url: null,
    event_count: 1,
    primary_place_id: null,
    ...overrides,
  };
}

function makePlace(overrides: Partial<Place> & Pick<Place, 'id' | 'slug' | 'name' | 'full_name'>): Place {
  return {
    place_type: 'town',
    parent_id: null,
    lat: 40,
    lng: -74,
    ...overrides,
  };
}

function makeSource(id: string, source_type: string): SourceRecord {
  return {
    id,
    citation: `Source ${id}`,
    source_type,
  };
}

function makeEvent(id: string, personId: string, overrides: Partial<ArchiveEvent> = {}): ArchiveEvent {
  return {
    id,
    title: 'Census record',
    scope: 'personal',
    event_kind: 'point_event',
    edtf_date: '1880',
    display_date: '1880',
    year: 1880,
    time_min: 1880,
    time_max: 1880,
    place_id: null,
    summary: '',
    participants: [{ person_id: personId, role: 'subject' }],
    sources: [],
    ...overrides,
  };
}

describe('treeColorOverlays', () => {
  const places: Place[] = [
    makePlace({
      id: 'plc_us',
      slug: 'usa',
      name: 'USA',
      full_name: 'United States of America',
      place_type: 'country',
    }),
    makePlace({
      id: 'plc_maine',
      slug: 'maine',
      name: 'Maine',
      full_name: 'Maine, USA',
      place_type: 'state',
      parent_id: 'plc_us',
    }),
    makePlace({
      id: 'plc_harbor',
      slug: 'harbor',
      name: 'Harbor Town',
      full_name: 'Harbor Town, Maine, USA',
      place_type: 'town',
      parent_id: 'plc_maine',
    }),
    makePlace({
      id: 'plc_uk',
      slug: 'uk',
      name: 'UK',
      full_name: 'United Kingdom',
      place_type: 'country',
    }),
    makePlace({
      id: 'plc_london',
      slug: 'london',
      name: 'London',
      full_name: 'London, UK',
      place_type: 'town',
      ancestor_ids: ['plc_uk'],
    }),
    makePlace({
      id: 'plc_ireland',
      slug: 'dublin',
      name: 'Dublin',
      full_name: 'Dublin, Ireland',
      place_type: 'town',
    }),
    makePlace({
      id: 'plc_italy',
      slug: 'naples',
      name: 'Naples',
      full_name: 'Naples, Italy',
      place_type: 'town',
    }),
    makePlace({
      id: 'plc_germany',
      slug: 'bremen',
      name: 'Bremen',
      full_name: 'Bremen, Germany',
      place_type: 'town',
    }),
    makePlace({
      id: 'plc_france',
      slug: 'lyon',
      name: 'Lyon',
      full_name: 'Lyon, France',
      place_type: 'town',
    }),
  ];
  const placesById = new Map<string, Place>(places.map((p) => [p.id, p]));

  const people: Person[] = [
    makePerson({
      id: 'p_well',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      branch: 'jones_line',
      portrait_url: '/media/sidney.jpg',
      primary_place_id: 'plc_harbor',
      has_primary_source: true,
    }),
    makePerson({
      id: 'p_us_extra',
      slug: 'sam-jones',
      full_name: 'Sam Jones',
      branch: 'jones_line',
      primary_place_id: 'plc_harbor',
      has_primary_source: true,
    }),
    makePerson({
      id: 'p_partial',
      slug: 'zhang-wei',
      full_name: 'Zhang Wei',
      branch: 'wei_line',
      media_count: 2,
      primary_place_id: 'plc_london',
      extensions: {
        research_ledger: {
          status: 'exhausted_online',
          exhausted_searches: [{ repository: 'Parish Register Index' }],
        },
      },
    }),
    makePerson({
      id: 'p_uk_extra',
      slug: 'lin-wei',
      full_name: 'Lin Wei',
      branch: 'wei_line',
      primary_place_id: 'plc_london',
      has_primary_source: true,
    }),
    makePerson({
      id: 'p_oral',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      branch: 'jones_line',
      primary_place_id: 'plc_ireland',
      has_primary_source: false,
    }),
    makePerson({
      id: 'p_offline',
      slug: 'morgan-lee',
      full_name: 'Morgan Lee',
      branch: 'jones_line',
      primary_place_id: 'plc_italy',
      extensions: {
        research_ledger: {
          status: 'offline_needed',
        },
      },
    }),
    makePerson({
      id: 'p_origin_5',
      slug: 'taylor-brown',
      full_name: 'Taylor Brown',
      branch: 'jones_line',
      primary_place_id: 'plc_germany',
      has_primary_source: true,
    }),
    makePerson({
      id: 'p_origin_6',
      slug: 'casey-mills',
      full_name: 'Casey Mills',
      branch: 'jones_line',
      primary_place_id: 'plc_france',
      has_primary_source: true,
    }),
    makePerson({
      id: 'p_no_place',
      slug: 'jordan-vale',
      full_name: 'Jordan Vale',
      branch: 'wei_line',
      primary_place_id: null,
      has_primary_source: true,
    }),
    makePerson({
      id: 'p_living_redacted',
      slug: 'living-person',
      full_name: 'Living',
      is_living: true,
    }),
  ];

  const bundle: ArchiveBundle = {
    meta: {
      build_mode: 'public',
      generated_at: '2026-01-01T00:00:00Z',
      counts: {
        people: people.length,
        living_redacted: 1,
        events: 5,
        residence_spans: 0,
        places: places.length,
        sources: 1,
      },
    },
    people,
    events: [
      makeEvent('ev_1', 'p_well', {
        title: 'Birth of Sidney Jones',
        category: 'birth',
        place_id: 'plc_us',
        sources: [{ source_id: 'src_vital', confidence: 'high' }],
      }),
      makeEvent('ev_2', 'p_well', {
        sources: [{ source_id: 'src_vital', confidence: 'high' }],
      }),
      makeEvent('ev_3', 'p_well', {
        sources: [{ source_id: 'src_vital', confidence: 'high' }],
      }),
      makeEvent('ev_4', 'p_partial', {
        title: 'Born in London',
        place_id: 'plc_london',
        sources: [{ source_id: 'src_vital', confidence: 'high' }],
      }),
      makeEvent('ev_5', 'p_partial', {
        sources: [],
      }),
    ],
    residence_spans: [],
    places,
    place_ancestors: { plc_london: ['plc_uk'] },
    kinship: [],
    sources: [makeSource('src_vital', 'vital_record')],
    narratives: [
      {
        id: 'nar_1',
        slug: 'sidney-bio',
        kind: 'biography',
        subject_person_id: 'p_well',
        title: 'Sidney Bio',
        body_md: 'Archival biography.',
        person_ids: ['p_well'],
        place_ids: [],
        event_ids: [],
        source_ids: [],
      },
      {
        id: 'nar_2',
        slug: 'family-note',
        kind: 'research_note',
        title: 'General Note',
        body_md: 'Research note.',
        person_ids: ['p_oral'],
        place_ids: [],
        event_ids: [],
        source_ids: [],
      },
    ],
    media: [
      {
        id: 'med_1',
        kind: 'document_scan',
        person_id: 'p_offline',
        file: '/media/doc.jpg',
        caption: 'Ship manifest',
      },
    ],
  };

  const branchLabelsById = new Map<string, string>([
    ['jones_line', 'Jones Line'],
    ['wei_line', 'Wei Line'],
  ]);

  it('normalizes country aliases and returns readable mode labels', () => {
    expect(normalizeOriginLabel('  U.S.A. ')).toBe('United States');
    expect(normalizeOriginLabel('United States of America')).toBe('United States');
    expect(normalizeOriginLabel('UK')).toBe('United Kingdom');
    expect(normalizeOriginLabel('Ireland')).toBe('Ireland');
    expect(normalizeOriginLabel('   ')).toBe('');

    expect(getTreeColorModeLabel('branch')).toBe('Branch');
    expect(getTreeColorModeLabel('completeness')).toBe('Completeness');
    expect(getTreeColorModeLabel('origin')).toBe('Birth origin');
    expect(getTreeColorModeLabel('media')).toBe('Media');
  });

  it('computes branch, completeness, origin, and media analytical buckets with live counts', () => {
    const branchResult = buildTreeColorOverlay({
      mode: 'branch',
      people,
      bundle,
      placesById,
      branchLabelsById,
      defaultBranchId: 'jones_line',
      personThumbMap: new Map(),
    });
    expect(branchResult.legendItems.map((i) => [i.label, i.count])).toEqual([
      ['Jones Line', 6],
      ['Wei Line', 3],
    ]);

    const completenessResult = buildTreeColorOverlay({
      mode: 'completeness',
      people,
      bundle,
      placesById,
      branchLabelsById,
      defaultBranchId: 'jones_line',
      personThumbMap: new Map(),
    });
    expect(completenessResult.byPersonId.get('p_well')?.key).toBe('completeness:well_documented');
    expect(completenessResult.byPersonId.get('p_partial')?.key).toBe('completeness:partially_cited');
    expect(completenessResult.byPersonId.get('p_oral')?.key).toBe('completeness:oral_seed');
    expect(completenessResult.byPersonId.has('p_living_redacted')).toBe(false);

    const originResult = buildTreeColorOverlay({
      mode: 'origin',
      people,
      bundle,
      placesById,
      branchLabelsById,
      defaultBranchId: 'jones_line',
      personThumbMap: new Map(),
    });
    expect(originResult.byPersonId.get('p_well')?.label).toBe('United States');
    expect(originResult.byPersonId.get('p_partial')?.label).toBe('United Kingdom');
    expect(originResult.byPersonId.get('p_no_place')?.key).toBe('origin:unrecorded');
    expect(originResult.legendItems.some((item) => item.key === 'origin:other' && item.count === 2)).toBe(
      true
    );

    const mediaResult = buildTreeColorOverlay({
      mode: 'media',
      people,
      bundle,
      placesById,
      branchLabelsById,
      defaultBranchId: 'jones_line',
      personThumbMap: new Map([['p_origin_5', '/thumbs/taylor.jpg']]),
    });
    expect(mediaResult.byPersonId.get('p_well')?.key).toBe('media:has_portrait');
    expect(mediaResult.byPersonId.get('p_origin_5')?.key).toBe('media:has_portrait');
    expect(mediaResult.byPersonId.get('p_partial')?.key).toBe('media:media_only');
    expect(mediaResult.byPersonId.get('p_offline')?.key).toBe('media:media_only');
    expect(mediaResult.byPersonId.get('p_oral')?.key).toBe('media:no_media');

    const emptyResult = buildTreeColorOverlay({
      mode: 'completeness',
      people: [],
      bundle: null,
      placesById,
      branchLabelsById,
      defaultBranchId: 'jones_line',
      personThumbMap: new Map(),
    });
    expect(emptyResult.legendItems).toEqual([]);
  });

  it('resolves GPS negative-evidence research clue badges while failing closed for living people', () => {
    const livingWithLedger = makePerson({
      id: 'p_living_named',
      slug: 'rowan-jones',
      full_name: 'Rowan Jones',
      is_living: true,
      has_primary_source: false,
      extensions: {
        research_ledger: {
          status: 'exhausted_online',
        },
      },
    });
    expect(resolvePersonResearchClueBadge(livingWithLedger)).toBeNull();
    expect(resolvePersonResearchClueBadge(people.at(-1) as Person)).toBeNull();

    const clues = buildTreeResearchCluesOverlay([...people, livingWithLedger]);
    expect(clues.byPersonId.get('p_oral')?.shortLabel).toBe('? Needs research');
    expect(clues.byPersonId.get('p_partial')?.shortLabel).toBe('⊘ Exhausted online');
    expect(clues.byPersonId.get('p_offline')?.shortLabel).toBe('⊘ Offline records needed');
    expect(clues.byPersonId.has('p_well')).toBe(false);
    expect(clues.legendItems.map((i) => [i.symbol, i.label, i.count])).toEqual([
      ['?', 'Needs research', 1],
      ['⊘', 'Exhausted online', 1],
      ['⊘', 'Offline records needed', 1],
    ]);

    // All-documented subset returns empty legend items
    const docOnly = buildTreeResearchCluesOverlay([people[0] as Person]);
    expect(docOnly.legendItems).toEqual([]);
  });

  it('handles missing places, dangling parent chains, fallback branch labels, and null bundle safely', () => {
    const brokenPlaces = new Map<string, Place>([
      [
        'plc_dangling',
        makePlace({
          id: 'plc_dangling',
          slug: 'dangling',
          name: 'Remote Parish',
          full_name: ' , ',
          parent_id: 'plc_missing_parent',
        }),
      ],
    ]);
    const subset: Person[] = [
      makePerson({
        id: 'p_a',
        slug: 'a',
        full_name: 'Alex One',
        branch: undefined,
        primary_place_id: 'plc_nonexistent',
      }),
      makePerson({
        id: 'p_b',
        slug: 'b',
        full_name: 'Sidney Two',
        branch: 'custom_branch',
        primary_place_id: 'plc_dangling',
      }),
    ];

    const branchRes = buildTreeColorOverlay({
      mode: 'branch',
      people: subset,
      bundle: null,
      placesById: brokenPlaces,
      branchLabelsById: new Map(),
      defaultBranchId: 'default_line',
      personThumbMap: new Map(),
    });
    expect(branchRes.legendItems.map((i) => i.label)).toEqual(['custom_branch', 'default_line']);

    const originRes = buildTreeColorOverlay({
      mode: 'origin',
      people: subset,
      bundle: null,
      placesById: brokenPlaces,
      branchLabelsById: new Map(),
      defaultBranchId: 'default_line',
      personThumbMap: new Map(),
    });
    expect(originRes.byPersonId.get('p_a')?.key).toBe('origin:unrecorded');
    expect(originRes.byPersonId.get('p_b')?.label).toBe('Remote Parish');

    const compNullBundle = buildTreeColorOverlay({
      mode: 'completeness',
      people: subset,
      bundle: null,
      placesById: brokenPlaces,
      branchLabelsById: new Map(),
      defaultBranchId: 'default_line',
      personThumbMap: new Map(),
    });
    expect(compNullBundle.legendItems.map((i) => i.key)).toEqual(['completeness:oral_seed']);

    const mediaNullBundle = buildTreeColorOverlay({
      mode: 'media',
      people: subset,
      bundle: null,
      placesById: brokenPlaces,
      branchLabelsById: new Map(),
      defaultBranchId: 'default_line',
      personThumbMap: new Map(),
    });
    expect(mediaNullBundle.legendItems).toEqual([
      expect.objectContaining({ key: 'media:no_media', count: 2 }),
    ]);
  });

  it('memoizes archive bundle indexes per ArchiveBundle across repeated overlay computations', () => {
    let eventReads = 0;
    const trackedBundle: ArchiveBundle = {
      ...bundle,
      get events() {
        eventReads += 1;
        return bundle.events;
      },
    };

    const comp = buildTreeColorOverlay({
      mode: 'completeness',
      people,
      bundle: trackedBundle,
      placesById,
      branchLabelsById,
      defaultBranchId: 'jones_line',
      personThumbMap: new Map(),
    });
    const origin = buildTreeColorOverlay({
      mode: 'origin',
      people,
      bundle: trackedBundle,
      placesById,
      branchLabelsById,
      defaultBranchId: 'jones_line',
      personThumbMap: new Map(),
    });
    const media = buildTreeColorOverlay({
      mode: 'media',
      people,
      bundle: trackedBundle,
      placesById,
      branchLabelsById,
      defaultBranchId: 'jones_line',
      personThumbMap: new Map(),
    });

    expect(comp.byPersonId.get('p_well')?.key).toBe('completeness:well_documented');
    expect(origin.byPersonId.get('p_well')?.label).toBe('United States');
    expect(media.byPersonId.get('p_well')?.key).toBe('media:has_portrait');
    expect(eventReads).toBe(1);
  });
});
