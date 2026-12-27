import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { compileArchive } from './compileArchive.js';
import { applyPatchMutation } from './patch/entityMutators.js';
import { createPatchWorkingState } from './patch/patchState.js';
import { reconcileAffectedMedia, reconcilePersonAndEventDerivedStats } from './patch/reconcilers.js';
import { type BundlePatchMutation, patchCompiledBundle } from './patchArchive.js';
import { parseKinloomConfig } from './schemas/config.js';
import type {
  BuildMode,
  KinshipEdge,
  MediaItem,
  Narrative,
  Place,
  RawEvent,
  RawPerson,
  SourceRecord,
} from './schemas/entities.js';
import { deriveKinshipEdgeId, type EntityPayload } from './schemas/revisions.js';

interface SyntheticArchiveState {
  people: RawPerson[];
  events: RawEvent[];
  places: Place[];
  sources: SourceRecord[];
  kinship: KinshipEdge[];
  media: MediaItem[];
  narratives: Narrative[];
}

const TEST_CONFIG = parseKinloomConfig({
  site: {
    title: 'Cedar Valley Archive',
    familyName: 'Alder',
    gedcomSourceName: 'CEDAR_VALLEY_ARCHIVE',
  },
  defaultBranchId: 'alder_main',
  branches: [
    {
      id: 'alder_main',
      label: 'Alder Lineage',
      surnames: ['Alder'],
      lineageGroups: ['ancestor', 'descendant'],
    },
    { id: 'mercer_side', label: 'Mercer Side', surnames: ['Mercer'] },
  ],
  privacy: {
    livingCutoffYears: 101,
    referenceYear: 2026,
    privateModeShowsBirthYear: true,
    privateModeShowsBirthDate: false,
    stripLivingPortraits: true,
    stripLivingResidenceSpans: true,
  },
});

const FIXED_GENERATED_AT = '2026-11-24T00:00:00.000Z';

function buildBaseState(): SyntheticArchiveState {
  return {
    places: [
      {
        id: 'plc_usa',
        slug: 'usa',
        name: 'USA',
        full_name: 'USA',
        place_type: 'country',
        parent_id: null,
        lat: 39.8,
        lng: -98.5,
      },
      {
        id: 'plc_ohio',
        slug: 'ohio-usa',
        name: 'Ohio',
        full_name: 'Ohio, USA',
        place_type: 'state',
        parent_id: 'plc_usa',
        lat: 40.4,
        lng: -82.9,
      },
      {
        id: 'plc_cedar_county',
        slug: 'cedar-county-ohio',
        name: 'Cedar County',
        full_name: 'Cedar County, Ohio, USA',
        place_type: 'county',
        parent_id: 'plc_ohio',
        lat: 40.1,
        lng: -83.1,
      },
      {
        id: 'plc_riverdale',
        slug: 'riverdale-ohio',
        name: 'Riverdale',
        full_name: 'Riverdale, Cedar County, Ohio, USA',
        place_type: 'town',
        parent_id: 'plc_cedar_county',
        lat: 40.1,
        lng: -83.1,
      },
      {
        id: 'plc_oakton',
        slug: 'oakton-ohio',
        name: 'Oakton',
        full_name: 'Oakton, Cedar County, Ohio, USA',
        place_type: 'town',
        parent_id: 'plc_cedar_county',
        lat: 40.15,
        lng: -83.12,
      },
      {
        id: 'plc_westport',
        slug: 'westport-oregon',
        name: 'Westport',
        full_name: 'Westport, Oregon, USA',
        place_type: 'town',
        parent_id: 'plc_usa',
        lat: 45.5,
        lng: -122.6,
      },
    ],
    people: [
      {
        id: 'per_arthur',
        slug: 'arthur-alder',
        full_name: 'Arthur Alder',
        given_name: 'Arthur',
        surname: 'Alder',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'ancestor',
        birth_edtf: '1850-03-14',
        death_edtf: '1922-11-02',
        portrait_url: null,
      },
      {
        id: 'per_clara',
        slug: 'clara-mercer',
        full_name: 'Clara Mercer',
        given_name: 'Clara',
        surname: 'Mercer',
        alt_names: ['Clara Alder'],
        sex: 'F',
        is_living: false,
        lineage_group: 'descendant_spouse',
        birth_edtf: '1854-07-19',
        death_edtf: '1930-01-12',
        portrait_url: null,
      },
      {
        id: 'per_henry',
        slug: 'henry-alder',
        full_name: 'Henry Alder',
        given_name: 'Henry',
        surname: 'Alder',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'descendant',
        birth_edtf: '1878-05-09',
        death_edtf: '1948-08-22',
        portrait_url: null,
      },
      {
        id: 'per_elena',
        slug: 'elena-alder',
        full_name: 'Elena Alder',
        given_name: 'Elena',
        surname: 'Alder',
        alt_names: [],
        sex: 'F',
        is_living: true,
        lineage_group: 'descendant',
        birth_edtf: '1984-06-21',
        death_edtf: '',
        portrait_url: null,
      },
    ],
    events: [
      {
        id: 'evt_arthur_1880',
        title: 'Arthur Alder resided in Riverdale',
        scope: 'personal',
        event_kind: 'residence_anchor',
        category: 'homestead',
        edtf_date: '1880',
        place_id: 'plc_riverdale',
        summary: 'Enumerated in 1880 census.',
        severity_rank: 4,
        participants: [{ person_id: 'per_arthur', role: 'resident' }],
        sources: [{ source_id: 'src_1880', confidence: 'high' }],
      },
      {
        id: 'evt_arthur_1890',
        title: 'Arthur Alder resided in Oakton',
        scope: 'personal',
        event_kind: 'residence_anchor',
        category: 'homestead',
        edtf_date: '1890',
        place_id: 'plc_oakton',
        summary: 'Listed in 1890 directory.',
        severity_rank: 4,
        participants: [{ person_id: 'per_arthur', role: 'resident' }],
        sources: [{ source_id: 'src_1880', confidence: 'high' }],
      },
      {
        id: 'evt_clara_1885',
        title: 'Clara Mercer resided in Riverdale',
        scope: 'personal',
        event_kind: 'residence_anchor',
        category: 'homestead',
        edtf_date: '1885',
        place_id: 'plc_riverdale',
        summary: 'County tax list.',
        severity_rank: 3,
        participants: [{ person_id: 'per_clara', role: 'resident' }],
        sources: [],
      },
      {
        id: 'evt_clara_1895',
        title: 'Clara Mercer resided in Riverdale',
        scope: 'personal',
        event_kind: 'residence_anchor',
        category: 'homestead',
        edtf_date: '1895',
        place_id: 'plc_riverdale',
        summary: 'Town directory.',
        severity_rank: 3,
        participants: [{ person_id: 'per_clara', role: 'resident' }],
        sources: [],
      },
      {
        id: 'evt_elena_birth',
        title: 'Birth of Elena Alder',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'life_milestone',
        edtf_date: '1984-06-21',
        place_id: 'plc_riverdale',
        summary: 'Born in Riverdale.',
        severity_rank: 5,
        participants: [{ person_id: 'per_elena', role: 'birth_subject' }],
        sources: [],
      },
    ],
    sources: [
      {
        id: 'src_1880',
        citation: '1880 Federal Census (Ancestry GEDCOM @S1@)',
        source_type: 'census',
        repository: 'NARA',
      },
    ],
    kinship: [
      { from: 'per_arthur', to: 'per_clara', relation: 'spouse', family_xref: '@F1@' },
      { from: 'per_arthur', to: 'per_henry', relation: 'parent', family_xref: '@F1@' },
    ],
    media: [
      {
        id: 'med_arthur_portrait',
        kind: 'portrait',
        person_id: 'per_arthur',
        file: '/media/arthur.jpg',
        caption: 'Arthur Alder studio portrait',
      },
      {
        id: 'med_joint_stone',
        kind: 'headstone',
        person_ids: ['per_arthur', 'per_clara'],
        event_id: 'evt_arthur_1890',
        file: '/media/stone.jpg',
        caption: 'Family monument',
      },
    ],
    narratives: [
      {
        id: 'nar_settlement',
        slug: 'cedar-valley-settlement',
        title: 'Cedar Valley Settlement',
        body_md: 'Settled along Cedar Creek in the 1870s.',
        person_ids: ['per_arthur', 'per_clara'],
        place_ids: ['plc_riverdale'],
        event_ids: ['evt_arthur_1880'],
        source_ids: ['src_1880'],
      },
    ],
  };
}

function applyMutationToRawState(
  state: SyntheticArchiveState,
  mutation: BundlePatchMutation
): SyntheticArchiveState {
  const next = structuredClone(state);
  const { entity_type, entity_id, after_json } = mutation;

  const upsertOrDelete = <T extends { id: string }>(arr: T[], payload: EntityPayload | null): void => {
    const idx = arr.findIndex((item) => item.id === entity_id);
    if (payload === null) {
      if (idx !== -1) {
        arr.splice(idx, 1);
      }
      return;
    }
    const record = structuredClone(payload) as unknown as T;
    if (idx !== -1) {
      arr[idx] = record;
    } else {
      arr.push(record);
    }
  };

  switch (entity_type) {
    case 'person':
      upsertOrDelete(next.people, after_json);
      break;
    case 'event':
      upsertOrDelete(next.events, after_json);
      break;
    case 'place':
      upsertOrDelete(next.places, after_json);
      break;
    case 'source':
      upsertOrDelete(next.sources, after_json);
      break;
    case 'media':
      upsertOrDelete(next.media, after_json);
      break;
    case 'narrative':
      upsertOrDelete(next.narratives, after_json);
      break;
    case 'kinship_edge': {
      const idx = next.kinship.findIndex((e) => deriveKinshipEdgeId(e) === entity_id);
      if (after_json === null) {
        if (idx !== -1) {
          next.kinship.splice(idx, 1);
        }
      } else {
        const edge = structuredClone(after_json) as unknown as KinshipEdge;
        if (idx !== -1) {
          next.kinship[idx] = edge;
        } else {
          next.kinship.push(edge);
        }
      }
      break;
    }
  }
  return next;
}

function compileState(state: SyntheticArchiveState, mode: BuildMode, maxRevisionId: number) {
  return compileArchive({
    people: state.people,
    events: state.events,
    places: state.places,
    sources: state.sources,
    kinship: state.kinship,
    media: state.media,
    narratives: state.narratives,
    siteConfig: TEST_CONFIG,
    mode,
    generatedAt: FIXED_GENERATED_AT,
    maxRevisionId,
  }).bundle;
}

describe('patchCompiledBundle differential equivalence', () => {
  it('property: patchCompiledBundle matches full compileArchive across all entity types, actions, and build modes', async () => {
    const modeArb = fc.constantFrom<BuildMode>('private', 'public');
    const actionArb = fc.constantFrom<'create' | 'update' | 'delete' | 'restore' | 'revert'>(
      'create',
      'update',
      'delete',
      'restore',
      'revert'
    );
    const entityKindArb = fc.constantFrom<
      'person' | 'event' | 'place' | 'source' | 'media' | 'narrative' | 'kinship_edge'
    >('person', 'event', 'place', 'source', 'media', 'narrative', 'kinship_edge');

    await fc.assert(
      fc.property(
        modeArb,
        entityKindArb,
        actionArb,
        fc.integer({ min: 1840, max: 1920 }),
        fc.boolean(),
        fc.constantFrom('plc_riverdale', 'plc_oakton', 'plc_westport'),
        (mode, entityType, action, year, hasPrimarySource, placeId) => {
          const base = buildBaseState();
          const initialBundle = compileState(base, mode, 10);
          const beforeSnapshot = structuredClone(initialBundle);

          let mutation: BundlePatchMutation;

          switch (entityType) {
            case 'person': {
              if (action === 'create' || action === 'restore') {
                const newPerson: RawPerson = {
                  id: 'per_new_martha',
                  slug: 'martha-alder',
                  full_name: 'Martha Alder',
                  given_name: 'Martha',
                  surname: 'Alder',
                  alt_names: [],
                  sex: 'F',
                  is_living: false,
                  lineage_group: 'descendant',
                  birth_edtf: `${year}-04-10`,
                  death_edtf: `${year + 60}-09-01`,
                  portrait_url: null,
                  has_primary_source: hasPrimarySource,
                };
                mutation = {
                  revision_id: 11,
                  entity_type: 'person',
                  entity_id: newPerson.id,
                  action,
                  after_json: newPerson as unknown as EntityPayload,
                };
              } else if (action === 'delete') {
                mutation = {
                  revision_id: 11,
                  entity_type: 'person',
                  entity_id: 'per_henry',
                  action: 'delete',
                  after_json: null,
                };
              } else {
                const updated: RawPerson = {
                  ...base.people[1]!,
                  full_name: 'Clara E. Mercer',
                  birth_edtf: `${year}-07-19`,
                  has_primary_source: hasPrimarySource,
                };
                mutation = {
                  revision_id: 11,
                  entity_type: 'person',
                  entity_id: updated.id,
                  action,
                  after_json: updated as unknown as EntityPayload,
                };
              }
              break;
            }

            case 'event': {
              if (action === 'create' || action === 'restore') {
                const newEvent: RawEvent = {
                  id: 'evt_new_resi',
                  title: 'Henry Alder resided in valley',
                  scope: 'personal',
                  event_kind: 'residence_anchor',
                  category: 'homestead',
                  edtf_date: String(year),
                  place_id: placeId,
                  summary: 'Recorded in local tax roll (GEDCOM @I9@).',
                  severity_rank: 4,
                  participants: [{ person_id: 'per_arthur', role: 'resident' }],
                  sources: [{ source_id: 'src_1880', confidence: 'high' }],
                  has_primary_source: hasPrimarySource,
                };
                mutation = {
                  revision_id: 11,
                  entity_type: 'event',
                  entity_id: newEvent.id,
                  action,
                  after_json: newEvent as unknown as EntityPayload,
                };
              } else if (action === 'delete') {
                mutation = {
                  revision_id: 11,
                  entity_type: 'event',
                  entity_id: 'evt_arthur_1890',
                  action: 'delete',
                  after_json: null,
                };
              } else {
                const updated: RawEvent = {
                  ...base.events[0]!,
                  edtf_date: String(year),
                  place_id: placeId,
                  severity_rank: year % 5,
                  has_primary_source: hasPrimarySource,
                };
                mutation = {
                  revision_id: 11,
                  entity_type: 'event',
                  entity_id: updated.id,
                  action,
                  after_json: updated as unknown as EntityPayload,
                };
              }
              break;
            }

            case 'place': {
              if (action === 'create' || action === 'restore') {
                const newPlace: Place = {
                  id: 'plc_millbrook',
                  slug: 'millbrook-ohio',
                  name: 'Millbrook',
                  full_name: 'Millbrook, Cedar County, Ohio, USA',
                  place_type: 'town',
                  parent_id: 'plc_cedar_county',
                  lat: 40.12,
                  lng: -83.11,
                  has_primary_source: hasPrimarySource,
                };
                mutation = {
                  revision_id: 11,
                  entity_type: 'place',
                  entity_id: newPlace.id,
                  action,
                  after_json: newPlace as unknown as EntityPayload,
                };
              } else if (action === 'delete') {
                mutation = {
                  revision_id: 11,
                  entity_type: 'place',
                  entity_id: 'plc_oakton',
                  action: 'delete',
                  after_json: null,
                };
              } else {
                const updated: Place = {
                  ...base.places[4]!, // plc_oakton
                  lat: hasPrimarySource ? 40.15 : 44.0,
                  lng: hasPrimarySource ? -83.12 : -110.0,
                  parent_id: hasPrimarySource ? 'plc_cedar_county' : 'plc_usa',
                  has_primary_source: hasPrimarySource,
                };
                mutation = {
                  revision_id: 11,
                  entity_type: 'place',
                  entity_id: updated.id,
                  action,
                  after_json: updated as unknown as EntityPayload,
                };
              }
              break;
            }

            case 'source': {
              if (action === 'create' || action === 'restore') {
                const newSource: SourceRecord = {
                  id: 'src_1890_dir',
                  citation: '1890 Cedar County Directory (Ancestry GEDCOM @S9@)',
                  source_type: 'directory',
                  repository: 'County Historical Society',
                  has_primary_source: hasPrimarySource,
                };
                mutation = {
                  revision_id: 11,
                  entity_type: 'source',
                  entity_id: newSource.id,
                  action,
                  after_json: newSource as unknown as EntityPayload,
                };
              } else if (action === 'delete') {
                mutation = {
                  revision_id: 11,
                  entity_type: 'source',
                  entity_id: 'src_1880',
                  action: 'delete',
                  after_json: null,
                };
              } else {
                const updated: SourceRecord = {
                  ...base.sources[0]!,
                  citation: '1880 US Federal Census Revised (Ancestry GEDCOM @S1@)',
                  has_primary_source: hasPrimarySource,
                };
                mutation = {
                  revision_id: 11,
                  entity_type: 'source',
                  entity_id: updated.id,
                  action,
                  after_json: updated as unknown as EntityPayload,
                };
              }
              break;
            }

            case 'media': {
              if (action === 'create' || action === 'restore') {
                const newMedia: MediaItem = {
                  id: 'med_clara_portrait',
                  kind: 'portrait',
                  person_id: 'per_clara',
                  file: '/media/clara-portrait.jpg',
                  caption: 'Clara Mercer portrait',
                  has_primary_source: hasPrimarySource,
                };
                mutation = {
                  revision_id: 11,
                  entity_type: 'media',
                  entity_id: newMedia.id,
                  action,
                  after_json: newMedia as unknown as EntityPayload,
                };
              } else if (action === 'delete') {
                mutation = {
                  revision_id: 11,
                  entity_type: 'media',
                  entity_id: 'med_arthur_portrait',
                  action: 'delete',
                  after_json: null,
                };
              } else {
                const updated: MediaItem = {
                  ...base.media[1]!,
                  caption: 'Updated stone caption',
                  has_primary_source: hasPrimarySource,
                };
                mutation = {
                  revision_id: 11,
                  entity_type: 'media',
                  entity_id: updated.id,
                  action,
                  after_json: updated as unknown as EntityPayload,
                };
              }
              break;
            }

            case 'narrative': {
              if (action === 'create' || action === 'restore') {
                const newNarrative: Narrative = {
                  id: 'nar_mill',
                  slug: 'cedar-mill',
                  title: 'Cedar Mill Story',
                  body_md: 'Mill built near the creek.',
                  person_ids: ['per_henry'],
                  place_ids: ['plc_oakton'],
                  event_ids: [],
                  source_ids: [],
                  has_primary_source: hasPrimarySource,
                };
                mutation = {
                  revision_id: 11,
                  entity_type: 'narrative',
                  entity_id: newNarrative.id,
                  action,
                  after_json: newNarrative as unknown as EntityPayload,
                };
              } else if (action === 'delete') {
                mutation = {
                  revision_id: 11,
                  entity_type: 'narrative',
                  entity_id: 'nar_settlement',
                  action: 'delete',
                  after_json: null,
                };
              } else {
                const updated: Narrative = {
                  ...base.narratives[0]!,
                  title: 'Cedar Valley Settlement Revised',
                  has_primary_source: hasPrimarySource,
                };
                mutation = {
                  revision_id: 11,
                  entity_type: 'narrative',
                  entity_id: updated.id,
                  action,
                  after_json: updated as unknown as EntityPayload,
                };
              }
              break;
            }

            case 'kinship_edge': {
              if (action === 'create' || action === 'restore') {
                const edge: KinshipEdge = {
                  from: 'per_clara',
                  to: 'per_henry',
                  relation: 'parent',
                  family_xref: '@F1@',
                };
                mutation = {
                  revision_id: 11,
                  entity_type: 'kinship_edge',
                  entity_id: deriveKinshipEdgeId(edge),
                  action,
                  after_json: edge as unknown as EntityPayload,
                };
              } else if (action === 'delete') {
                mutation = {
                  revision_id: 11,
                  entity_type: 'kinship_edge',
                  entity_id: deriveKinshipEdgeId(base.kinship[1]!),
                  action: 'delete',
                  after_json: null,
                };
              } else {
                const updated: KinshipEdge = {
                  ...base.kinship[0]!,
                  family_xref: '@F99@',
                };
                mutation = {
                  revision_id: 11,
                  entity_type: 'kinship_edge',
                  entity_id: deriveKinshipEdgeId(updated),
                  action,
                  after_json: updated as unknown as EntityPayload,
                };
              }
              break;
            }
          }

          const patched = patchCompiledBundle(initialBundle, [mutation], TEST_CONFIG, mode, {
            generatedAt: FIXED_GENERATED_AT,
          });
          const nextState = applyMutationToRawState(base, mutation);
          const recompiled = compileState(nextState, mode, 11);

          // Pure: previousBundle is never mutated
          expect(initialBundle).toEqual(beforeSnapshot);
          // Exact equivalence against full recompile
          expect(patched).toEqual(recompiled);
        }
      ),
      { numRuns: 150 }
    );
  });

  it('handles flipping a deceased person to living by redacting events, dropping spans, and stripping media', () => {
    for (const mode of ['private', 'public'] as const) {
      const base = buildBaseState();
      const initial = compileState(base, mode, 5);
      const nowLiving: RawPerson = {
        ...base.people[0]!,
        is_living: true,
        birth_edtf: '1970-08-15',
        death_edtf: '',
      };
      const mutation: BundlePatchMutation = {
        revision_id: 6,
        entity_type: 'person',
        entity_id: nowLiving.id,
        action: 'update',
        after_json: nowLiving as unknown as EntityPayload,
      };
      const patched = patchCompiledBundle(initial, [mutation], TEST_CONFIG, mode, {
        generatedAt: FIXED_GENERATED_AT,
      });
      const expected = compileState(applyMutationToRawState(base, mutation), mode, 6);
      expect(patched).toEqual(expected);
    }
  });

  it('tracks uncited_entity_keys and max_revision_id across multi-mutation batches', () => {
    const base = buildBaseState();
    const initial = compileState(base, 'private', 20);
    expect(initial.meta.max_revision_id).toBe(20);
    expect(initial.meta.uncited_entity_keys).toBeUndefined();

    const uncitedEvent: RawEvent = {
      id: 'evt_memory_story',
      title: 'Family memory of barn raising',
      scope: 'family',
      event_kind: 'point_event',
      edtf_date: '1902',
      place_id: 'plc_riverdale',
      summary: 'Recalled by descendants.',
      participants: [{ person_id: 'per_henry', role: 'participant' }],
      sources: [],
      has_primary_source: false,
    };

    const patched1 = patchCompiledBundle(
      initial,
      [
        {
          revision_id: 21,
          entity_type: 'event',
          entity_id: uncitedEvent.id,
          action: 'create',
          after_json: uncitedEvent as unknown as EntityPayload,
          has_primary_source: false,
        },
      ],
      TEST_CONFIG,
      'private',
      { generatedAt: FIXED_GENERATED_AT }
    );

    expect(patched1.meta.max_revision_id).toBe(21);
    expect(patched1.meta.uncited_entity_keys).toEqual(['event:evt_memory_story']);

    const citedEvent: RawEvent = {
      ...uncitedEvent,
      sources: [{ source_id: 'src_1880', confidence: 'high' }],
      has_primary_source: true,
    };
    const patched2 = patchCompiledBundle(
      patched1,
      [
        {
          revision_id: 22,
          entity_type: 'event',
          entity_id: citedEvent.id,
          action: 'update',
          after_json: citedEvent as unknown as EntityPayload,
          has_primary_source: true,
        },
      ],
      TEST_CONFIG,
      'private',
      { generatedAt: FIXED_GENERATED_AT }
    );

    expect(patched2.meta.max_revision_id).toBe(22);
    expect(patched2.meta.uncited_entity_keys).toBeUndefined();
  });

  it('preserves siteConfig.pronunciations identically to compileArchive across non-empty patches and falls back to previousBundle.pronunciations', () => {
    const configWithPronunciations = parseKinloomConfig({
      ...TEST_CONFIG,
      pronunciations: {
        Alder: { phonetic: 'AWL-der', ipa: 'ˈɔːldər', language: 'en-US' },
        Mercer: { phonetic: 'MER-ser', ipa: 'ˈmɜːrsər', language: 'en-US' },
      },
    });
    const base = buildBaseState();
    const initial = compileArchive({
      people: base.people,
      events: base.events,
      places: base.places,
      sources: base.sources,
      kinship: base.kinship,
      media: base.media,
      narratives: base.narratives,
      siteConfig: configWithPronunciations,
      mode: 'private',
      generatedAt: FIXED_GENERATED_AT,
      maxRevisionId: 30,
    }).bundle;

    const updatedPerson: RawPerson = {
      ...base.people[0]!,
      full_name: 'Arthur J. Alder',
      has_primary_source: true,
    };
    const mutation: BundlePatchMutation = {
      revision_id: 31,
      entity_type: 'person',
      entity_id: updatedPerson.id,
      action: 'update',
      after_json: updatedPerson as unknown as EntityPayload,
      has_primary_source: true,
    };

    const patched = patchCompiledBundle(initial, [mutation], configWithPronunciations, 'private', {
      generatedAt: FIXED_GENERATED_AT,
    });
    const recompiled = compileArchive({
      people: applyMutationToRawState(base, mutation).people,
      events: base.events,
      places: base.places,
      sources: base.sources,
      kinship: base.kinship,
      media: base.media,
      narratives: base.narratives,
      siteConfig: configWithPronunciations,
      mode: 'private',
      generatedAt: FIXED_GENERATED_AT,
      maxRevisionId: 31,
    }).bundle;

    expect(patched).toEqual(recompiled);
    expect(patched.pronunciations).toEqual(configWithPronunciations.pronunciations);
    expect(patched.pronunciations).not.toBe(configWithPronunciations.pronunciations);
    expect(patched.pronunciations).not.toBe(initial.pronunciations);

    // Fallback: when siteConfig.pronunciations is absent, retain previousBundle.pronunciations cleanly
    const patchedFallback = patchCompiledBundle(initial, [mutation], TEST_CONFIG, 'private', {
      generatedAt: FIXED_GENERATED_AT,
    });
    expect(patchedFallback.pronunciations).toEqual(initial.pronunciations);
    expect(patchedFallback.pronunciations).not.toBe(initial.pronunciations);
  });

  it('keeps untouched collection array references identical to previousBundle and never mutates previousBundle', () => {
    const base = buildBaseState();
    const initial = compileState(base, 'private', 40);
    const snapshotBefore = structuredClone(initial);

    // 1. Update a single source -> only `sources` is cloned; all other 6 collections keep reference equality
    const updatedSource: SourceRecord = {
      ...base.sources[0]!,
      citation: '1880 Federal Census, Cedar County, Ohio',
    };
    const afterSourcePatch = patchCompiledBundle(
      initial,
      [
        {
          revision_id: 41,
          entity_type: 'source',
          entity_id: updatedSource.id,
          action: 'update',
          after_json: updatedSource as unknown as EntityPayload,
          has_primary_source: true,
        },
      ],
      TEST_CONFIG,
      'private',
      { generatedAt: FIXED_GENERATED_AT }
    );

    expect(afterSourcePatch.sources).not.toBe(initial.sources);
    expect(afterSourcePatch.people).toBe(initial.people);
    expect(afterSourcePatch.events).toBe(initial.events);
    expect(afterSourcePatch.places).toBe(initial.places);
    expect(afterSourcePatch.kinship).toBe(initial.kinship);
    expect(afterSourcePatch.media).toBe(initial.media);
    expect(afterSourcePatch.narratives).toBe(initial.narratives);
    expect(afterSourcePatch.residence_spans).toBe(initial.residence_spans);
    expect(afterSourcePatch.place_ancestors).toBe(initial.place_ancestors);

    // 2. Update a single person's alt_names (no rename, no living transition) -> only `people` is cloned
    const updatedPerson: RawPerson = {
      ...base.people[0]!,
      alt_names: ['Art Alder'],
    };
    const afterPersonPatch = patchCompiledBundle(
      afterSourcePatch,
      [
        {
          revision_id: 42,
          entity_type: 'person',
          entity_id: updatedPerson.id,
          action: 'update',
          after_json: updatedPerson as unknown as EntityPayload,
          has_primary_source: true,
        },
      ],
      TEST_CONFIG,
      'private',
      { generatedAt: FIXED_GENERATED_AT }
    );

    expect(afterPersonPatch.people).not.toBe(afterSourcePatch.people);
    expect(afterPersonPatch.people[1]).toBe(afterSourcePatch.people[1]);
    expect(afterPersonPatch.events).toBe(afterSourcePatch.events);
    expect(afterPersonPatch.places).toBe(afterSourcePatch.places);
    expect(afterPersonPatch.sources).toBe(afterSourcePatch.sources);
    expect(afterPersonPatch.kinship).toBe(afterSourcePatch.kinship);
    expect(afterPersonPatch.media).toBe(afterSourcePatch.media);
    expect(afterPersonPatch.narratives).toBe(afterSourcePatch.narratives);

    // 3. Deleting a non-existent narrative when narratives is undefined keeps narratives undefined
    const withoutNarratives = compileArchive({
      people: base.people,
      events: base.events,
      places: base.places,
      sources: base.sources,
      kinship: base.kinship,
      media: base.media,
      siteConfig: TEST_CONFIG,
      mode: 'private',
      generatedAt: FIXED_GENERATED_AT,
      maxRevisionId: 50,
    }).bundle;
    expect(withoutNarratives.narratives).toBeUndefined();

    const afterMissingDelete = patchCompiledBundle(
      withoutNarratives,
      [
        {
          revision_id: 51,
          entity_type: 'narrative',
          entity_id: 'nar_does_not_exist',
          action: 'delete',
          after_json: null,
        },
      ],
      TEST_CONFIG,
      'private',
      { generatedAt: FIXED_GENERATED_AT }
    );
    expect(afterMissingDelete.narratives).toBeUndefined();
    expect(afterMissingDelete.people).toBe(withoutNarratives.people);
    expect(afterMissingDelete.events).toBe(withoutNarratives.events);
    expect(afterMissingDelete.places).toBe(withoutNarratives.places);
    expect(afterMissingDelete.sources).toBe(withoutNarratives.sources);
    expect(afterMissingDelete.kinship).toBe(withoutNarratives.kinship);
    expect(afterMissingDelete.media).toBe(withoutNarratives.media);

    // Verify original bundle was never mutated in place
    expect(initial).toEqual(snapshotBefore);
  });

  it('never mutates any element object in place across event_count, media_count, place_ancestors, and public redaction patches', () => {
    const deepFreeze = <T>(value: T): T => {
      if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value as Record<string, unknown>)) {
          deepFreeze(child);
        }
      }
      return value;
    };

    const base = buildBaseState();
    // Add a mixed deceased event + linked narrative + source mentioning Henry Alder so transitioning Henry to living triggers redaction
    base.events.push({
      id: 'evt_henry_clara_1920',
      title: 'Henry Alder visited Clara Mercer',
      scope: 'personal',
      event_kind: 'point_event',
      category: 'life_milestone',
      edtf_date: '1920-05-01',
      place_id: 'plc_riverdale',
      summary: 'Henry Alder met Clara Mercer in Riverdale.',
      severity_rank: 3,
      participants: [
        { person_id: 'per_henry', role: 'visitor' },
        { person_id: 'per_clara', role: 'host' },
      ],
      sources: [
        {
          source_id: 'src_1880',
          confidence: 'high',
          citation_detail: 'Diary of Henry Alder',
        },
      ],
    });
    base.sources.push({
      id: 'src_henry_diary',
      source_type: 'letter',
      citation: 'Letters of Henry Alder, 1920',
      author: 'Henry Alder',
    });
    base.narratives.push({
      id: 'nar_henry_story',
      slug: 'henry-story',
      title: 'Henry Alder in Riverdale',
      summary: 'Notes about Henry Alder.',
      body_md: 'Henry Alder lived near Riverdale.',
      subject_person_id: 'per_henry',
      person_ids: ['per_henry', 'per_clara'],
      place_ids: ['plc_riverdale'],
      event_ids: ['evt_henry_clara_1920'],
      source_ids: ['src_henry_diary'],
    });
    base.narratives.push({
      id: 'nar_unlinked_story',
      slug: 'unlinked-story',
      title: 'Town notes mentioning Henry Alder',
      summary: 'Unlinked note mentioning Henry Alder.',
      body_md: 'Henry Alder was noted in town records.',
      person_ids: ['per_arthur'],
      place_ids: ['plc_riverdale'],
      event_ids: [],
      source_ids: [],
    });

    const initial = deepFreeze(
      compileArchive({
        people: base.people,
        events: base.events,
        places: base.places,
        sources: base.sources,
        kinship: base.kinship,
        media: base.media,
        narratives: base.narratives,
        siteConfig: TEST_CONFIG,
        mode: 'public',
        generatedAt: FIXED_GENERATED_AT,
        maxRevisionId: 100,
      }).bundle
    );
    const initialSnapshot = structuredClone(initial);

    // 1. Add event -> updates Arthur's event_count without mutating frozen previous Person object
    const prevArthur = initial.people.find((p) => p.id === 'per_arthur')!;
    const prevClara = initial.people.find((p) => p.id === 'per_clara')!;
    const afterEvent = deepFreeze(
      patchCompiledBundle(
        initial,
        [
          {
            revision_id: 101,
            entity_type: 'event',
            entity_id: 'evt_arthur_1899',
            action: 'create',
            after_json: {
              id: 'evt_arthur_1899',
              title: 'Arthur Alder deed',
              scope: 'personal',
              event_kind: 'point_event',
              category: 'life_milestone',
              edtf_date: '1899-04-01',
              place_id: 'plc_westport',
              summary: 'Recorded land deed.',
              severity_rank: 3,
              participants: [{ person_id: 'per_arthur', role: 'grantee' }],
              sources: [],
            } as unknown as EntityPayload,
            has_primary_source: true,
          },
        ],
        TEST_CONFIG,
        'public',
        { generatedAt: FIXED_GENERATED_AT }
      )
    );
    const nextArthur1 = afterEvent.people.find((p) => p.id === 'per_arthur')!;
    expect(nextArthur1).not.toBe(prevArthur);
    expect(nextArthur1.event_count).toBe(prevArthur.event_count + 1);
    expect(afterEvent.people.find((p) => p.id === 'per_clara')).toBe(prevClara);

    // 2. Add portrait media -> updates Clara's media_count & portrait_url without mutating frozen Person object
    const afterMedia = deepFreeze(
      patchCompiledBundle(
        afterEvent,
        [
          {
            revision_id: 102,
            entity_type: 'media',
            entity_id: 'med_clara_new',
            action: 'create',
            after_json: {
              id: 'med_clara_new',
              kind: 'portrait',
              file: '/media/clara-1899.jpg',
              caption: 'Clara Mercer portrait',
              person_id: 'per_clara',
              person_ids: ['per_clara'],
            } as unknown as EntityPayload,
            has_primary_source: true,
          },
        ],
        TEST_CONFIG,
        'public',
        { generatedAt: FIXED_GENERATED_AT }
      )
    );
    const nextClara = afterMedia.people.find((p) => p.id === 'per_clara')!;
    expect(nextClara).not.toBe(prevClara);
    expect(nextClara.media_count).toBe((prevClara.media_count ?? 0) + 1);
    expect(nextClara.portrait_url).toBe('/media/clara-1899.jpg');
    expect(afterMedia.people.find((p) => p.id === 'per_arthur')).toBe(nextArthur1);

    // 3. Reparent plc_riverdale -> updates event.place_ancestors on existing events without mutating frozen Event objects
    const prevRiverdaleEvent = afterMedia.events.find((e) => e.id === 'evt_arthur_1880')!;
    const prevOaktonEvent = afterMedia.events.find((e) => e.id === 'evt_arthur_1890')!;
    const afterPlace = deepFreeze(
      patchCompiledBundle(
        afterMedia,
        [
          {
            revision_id: 103,
            entity_type: 'place',
            entity_id: 'plc_riverdale',
            action: 'update',
            after_json: {
              ...base.places.find((pl) => pl.id === 'plc_riverdale')!,
              parent_id: 'plc_westport',
            } as unknown as EntityPayload,
            has_primary_source: true,
          },
        ],
        TEST_CONFIG,
        'public',
        { generatedAt: FIXED_GENERATED_AT }
      )
    );
    const nextRiverdaleEvent = afterPlace.events.find((e) => e.id === 'evt_arthur_1880')!;
    expect(nextRiverdaleEvent).not.toBe(prevRiverdaleEvent);
    expect(nextRiverdaleEvent.place_ancestors).toContain('plc_westport');
    expect(afterPlace.events.find((e) => e.id === 'evt_arthur_1890')).toBe(prevOaktonEvent);

    // 4. Transition Henry Alder to living in public mode -> redacts event, linked & unlinked narratives, and sources without mutating frozen objects
    const prevMixedEvent = afterPlace.events.find((e) => e.id === 'evt_henry_clara_1920')!;
    const prevLinkedNar = afterPlace.narratives?.find((n) => n.id === 'nar_henry_story');
    const prevUnlinkedNar = afterPlace.narratives?.find((n) => n.id === 'nar_unlinked_story');
    const prevDiarySource = afterPlace.sources.find((s) => s.id === 'src_henry_diary')!;
    expect(prevLinkedNar).toBeDefined();
    expect(prevUnlinkedNar).toBeDefined();
    const afterLiving = deepFreeze(
      patchCompiledBundle(
        afterPlace,
        [
          {
            revision_id: 104,
            entity_type: 'person',
            entity_id: 'per_henry',
            action: 'update',
            after_json: {
              ...base.people.find((p) => p.id === 'per_henry')!,
              is_living: true,
              birth_edtf: '1988-05-09',
              death_edtf: '',
            } as unknown as EntityPayload,
            has_primary_source: true,
          },
        ],
        TEST_CONFIG,
        'public',
        { generatedAt: FIXED_GENERATED_AT }
      )
    );
    const nextMixedEvent = afterLiving.events.find((e) => e.id === 'evt_henry_clara_1920')!;
    const nextLinkedNar = afterLiving.narratives?.find((n) => n.id === 'nar_henry_story');
    const nextUnlinkedNar = afterLiving.narratives?.find((n) => n.id === 'nar_unlinked_story');
    const nextDiarySource = afterLiving.sources.find((s) => s.id === 'src_henry_diary')!;

    expect(nextMixedEvent).not.toBe(prevMixedEvent);
    expect(nextMixedEvent.title).not.toContain('Henry Alder');
    expect(nextLinkedNar).toBeDefined();
    expect(nextLinkedNar).not.toBe(prevLinkedNar);
    expect(nextLinkedNar?.body_md).not.toContain('Henry Alder');
    expect(nextUnlinkedNar).toBeDefined();
    expect(nextUnlinkedNar).not.toBe(prevUnlinkedNar);
    expect(nextUnlinkedNar?.body_md).not.toContain('Henry Alder');
    expect(nextDiarySource).not.toBe(prevDiarySource);
    expect(nextDiarySource.citation).not.toContain('Henry Alder');

    // Original deeply-frozen bundle remains completely intact
    expect(initial).toEqual(initialSnapshot);
  });

  it('matches compileArchive for mixed event inserts, date-reordering updates, deletes, same-ID create-then-delete, and co-batched media', () => {
    for (const mode of ['private', 'public'] as const) {
      const base = buildBaseState();
      const initial = compileState(base, mode, 100);
      const initialSnapshot = structuredClone(initial);

      const newInsertedEvent: RawEvent = {
        id: 'evt_batch_inserted',
        title: 'Arthur Alder land patent',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'property',
        edtf_date: '1875-04-01',
        place_id: 'plc_riverdale',
        summary: 'Land patent recorded in Cedar County.',
        severity_rank: 4,
        participants: [{ person_id: 'per_arthur', role: 'principal' }],
        sources: [{ source_id: 'src_1880', confidence: 'high' }],
        has_primary_source: true,
      };
      const ephemeralEvent: RawEvent = {
        id: 'evt_batch_ephemeral',
        title: 'Temporary draft event',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'other',
        edtf_date: '1860-01-01',
        place_id: 'plc_oakton',
        summary: 'Created and deleted in the same batch.',
        severity_rank: 2,
        participants: [{ person_id: 'per_clara', role: 'participant' }],
        sources: [],
        has_primary_source: false,
      };
      const reorderedEvent: RawEvent = {
        ...base.events[1]!, // evt_arthur_1890 -> move earlier to 1870
        edtf_date: '1870-02-15',
        summary: 'Reordered earlier in timeline.',
      };
      const recreatedEvent: RawEvent = {
        ...base.events[2]!, // evt_clara_1885 -> deleted then recreated with new date
        edtf_date: '1899-11-20',
        summary: 'Recreated after delete in same batch.',
      };
      const mediaOnInsertedEvent: MediaItem = {
        id: 'med_on_inserted_evt',
        file: '/media/land-patent.jpg',
        kind: 'document_scan',
        caption: 'Land patent scan',
        event_id: newInsertedEvent.id,
        person_ids: ['per_arthur'],
        has_primary_source: true,
      };
      const mediaOnDeletedEvent: MediaItem = {
        id: 'med_on_deleted_evt',
        file: '/media/ephemeral-doc.jpg',
        kind: 'document_scan',
        caption: 'Attached after ephemeral event deleted',
        event_id: ephemeralEvent.id,
        person_ids: ['per_clara'],
        has_primary_source: true,
      };

      const mutations: BundlePatchMutation[] = [
        {
          revision_id: 101,
          entity_type: 'event',
          entity_id: newInsertedEvent.id,
          action: 'create',
          after_json: newInsertedEvent as unknown as EntityPayload,
          has_primary_source: true,
        },
        {
          revision_id: 102,
          entity_type: 'event',
          entity_id: ephemeralEvent.id,
          action: 'create',
          after_json: ephemeralEvent as unknown as EntityPayload,
          has_primary_source: false,
        },
        {
          revision_id: 103,
          entity_type: 'event',
          entity_id: reorderedEvent.id,
          action: 'update',
          after_json: reorderedEvent as unknown as EntityPayload,
          has_primary_source: true,
        },
        {
          revision_id: 104,
          entity_type: 'event',
          entity_id: ephemeralEvent.id,
          action: 'delete',
          after_json: null,
        },
        {
          revision_id: 105,
          entity_type: 'event',
          entity_id: base.events[2]!.id,
          action: 'delete',
          after_json: null,
        },
        {
          revision_id: 106,
          entity_type: 'event',
          entity_id: recreatedEvent.id,
          action: 'create',
          after_json: recreatedEvent as unknown as EntityPayload,
          has_primary_source: true,
        },
        {
          revision_id: 107,
          entity_type: 'media',
          entity_id: mediaOnInsertedEvent.id,
          action: 'create',
          after_json: mediaOnInsertedEvent as unknown as EntityPayload,
          has_primary_source: true,
        },
        {
          revision_id: 108,
          entity_type: 'media',
          entity_id: mediaOnDeletedEvent.id,
          action: 'create',
          after_json: mediaOnDeletedEvent as unknown as EntityPayload,
          has_primary_source: true,
        },
      ];

      const patched = patchCompiledBundle(initial, mutations, TEST_CONFIG, mode, {
        generatedAt: FIXED_GENERATED_AT,
      });

      let expectedState = base;
      for (const m of mutations) {
        expectedState = applyMutationToRawState(expectedState, m);
      }
      const expected = compileState(expectedState, mode, 108);

      expect(patched).toEqual(expected);
      expect(initial).toEqual(initialSnapshot);
    }
  });

  it('preserves kinship key-change semantics, deletes, and bulk inserts with lazy kinshipIdxById', () => {
    for (const mode of ['private', 'public'] as const) {
      const base = buildBaseState();
      const existingEdge: KinshipEdge = {
        from: 'per_arthur',
        relation: 'spouse',
        to: 'per_clara',
      };
      const secondEdge: KinshipEdge = {
        from: 'per_arthur',
        relation: 'parent',
        to: 'per_henry',
      };
      base.kinship = [existingEdge, secondEdge];
      const initial = compileState(base, mode, 200);
      const initialSnapshot = structuredClone(initial);

      const renamedEdge: KinshipEdge = {
        from: 'per_clara',
        relation: 'spouse',
        to: 'per_arthur',
        family_xref: '@F_UPDATED@',
      };
      const updatedInPlaceByParsedId: KinshipEdge = {
        ...secondEdge,
        family_xref: '@F_SECOND@',
      };
      const insertedEdge: KinshipEdge = {
        from: 'per_clara',
        relation: 'parent',
        to: 'per_henry',
      };

      const mutations: BundlePatchMutation[] = [
        // Update where entity_id differs from deriveKinshipEdgeId(parsed) -> updates key in place
        {
          revision_id: 201,
          entity_type: 'kinship_edge',
          entity_id: deriveKinshipEdgeId(existingEdge),
          action: 'update',
          after_json: renamedEdge as unknown as EntityPayload,
        },
        // Follow-up update targeting the newly changed key
        {
          revision_id: 202,
          entity_type: 'kinship_edge',
          entity_id: deriveKinshipEdgeId(renamedEdge),
          action: 'update',
          after_json: { ...renamedEdge, family_xref: '@F_UPDATED_2@' } as unknown as EntityPayload,
        },
        // Fallback lookup by deriveKinshipEdgeId(parsed) when entity_id doesn't match
        {
          revision_id: 203,
          entity_type: 'kinship_edge',
          entity_id: 'per_nonexistent:parent:per_henry',
          action: 'update',
          after_json: updatedInPlaceByParsedId as unknown as EntityPayload,
        },
        // Insert new edge
        {
          revision_id: 204,
          entity_type: 'kinship_edge',
          entity_id: deriveKinshipEdgeId(insertedEdge),
          action: 'create',
          after_json: insertedEdge as unknown as EntityPayload,
        },
        // Delete secondEdge
        {
          revision_id: 205,
          entity_type: 'kinship_edge',
          entity_id: deriveKinshipEdgeId(secondEdge),
          action: 'delete',
          after_json: null,
        },
      ];

      const patched = patchCompiledBundle(initial, mutations, TEST_CONFIG, mode, {
        generatedAt: FIXED_GENERATED_AT,
      });

      const expectedState = structuredClone(base);
      expectedState.kinship = [{ ...renamedEdge, family_xref: '@F_UPDATED_2@' }, insertedEdge];
      const expected = compileState(expectedState, mode, 205);

      expect(patched).toEqual(expected);
      expect(initial).toEqual(initialSnapshot);
    }
  });

  it('handles person deletes with mid-batch public redaction and living_redacted count accurately', () => {
    for (const mode of ['private', 'public'] as const) {
      const base = buildBaseState();
      const secondLiving: RawPerson = {
        id: 'per_jordan',
        slug: 'jordan-alder',
        full_name: 'Jordan Alder',
        given_name: 'Jordan',
        surname: 'Alder',
        alt_names: [],
        sex: 'X',
        is_living: true,
        lineage_group: 'descendant',
        birth_edtf: '1992-08-12',
        death_edtf: '',
        portrait_url: null,
      };
      base.people.push(secondLiving);
      const initial = compileState(base, mode, 300);

      const newSourceMentioningLiving: SourceRecord = {
        id: 'src_letter_living',
        citation: 'Family letter from Jordan Alder in Riverdale',
        source_type: 'correspondence',
        repository: 'Family Papers',
      };
      const newEventForLiving: RawEvent = {
        id: 'evt_jordan_milestone',
        title: 'Note about Jordan Alder',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'other',
        edtf_date: '1910-05-01',
        place_id: 'plc_riverdale',
        summary: 'Mentions Jordan Alder in archival index.',
        severity_rank: 3,
        participants: [{ person_id: 'per_henry', role: 'participant' }],
        sources: [],
      };
      const newNarrativeMentioningLiving: Narrative = {
        id: 'nar_tombstone_redaction',
        slug: 'tombstone-redaction-story',
        title: 'Story mentioning Arthur Alder and Elena Alder',
        body_md: 'Arthur Alder built the mill; Elena Alder preserved the ledger.',
        person_ids: ['per_henry'],
        place_ids: ['plc_riverdale'],
        event_ids: [],
        source_ids: [],
      };

      const mutations: BundlePatchMutation[] = [
        // Delete living person per_jordan and deceased person per_clara first
        {
          revision_id: 301,
          entity_type: 'person',
          entity_id: 'per_jordan',
          action: 'delete',
          after_json: null,
        },
        {
          revision_id: 302,
          entity_type: 'person',
          entity_id: 'per_clara',
          action: 'delete',
          after_json: null,
        },
        // Now mutate source, event, and narrative mid-batch (triggers getLivingPattern() and
        // getUnlinkedLivingPattern() while state.people has undefined tombstones)
        {
          revision_id: 303,
          entity_type: 'source',
          entity_id: newSourceMentioningLiving.id,
          action: 'create',
          after_json: newSourceMentioningLiving as unknown as EntityPayload,
        },
        {
          revision_id: 304,
          entity_type: 'event',
          entity_id: newEventForLiving.id,
          action: 'create',
          after_json: newEventForLiving as unknown as EntityPayload,
        },
        {
          revision_id: 305,
          entity_type: 'narrative',
          entity_id: newNarrativeMentioningLiving.id,
          action: 'create',
          after_json: newNarrativeMentioningLiving as unknown as EntityPayload,
        },
      ];

      const patched = patchCompiledBundle(initial, mutations, TEST_CONFIG, mode, {
        generatedAt: FIXED_GENERATED_AT,
        ...(mode === 'public' ? { livingNames: ['Elena Alder'] } : {}),
      });

      let expectedState = base;
      for (const m of mutations) {
        expectedState = applyMutationToRawState(expectedState, m);
      }
      const expected = compileState(expectedState, mode, 305);

      expect(patched).toEqual(expected);
      expect(patched.meta.counts.living_redacted).toBe(expected.meta.counts.living_redacted);
      if (mode === 'public') {
        const createdNar = patched.narratives?.find((n) => n.id === newNarrativeMentioningLiving.id);
        expect(createdNar?.body_md).not.toContain('Elena Alder');
        expect(createdNar?.body_md).toContain('Arthur Alder');
      }
    }
  });

  it('matches compileArchive across multi-place updates and 100-item event/kinship batches', () => {
    const base = buildBaseState();
    // Add 100 events so we can reorder 100 events in one batch
    for (let i = 0; i < 100; i += 1) {
      base.events.push({
        id: `evt_bulk_${String(i).padStart(3, '0')}`,
        title: `Bulk event ${i}`,
        scope: 'personal',
        event_kind: i % 2 === 0 ? 'residence_anchor' : 'point_event',
        category: i % 2 === 0 ? 'homestead' : 'other',
        edtf_date: `${1860 + (i % 40)}-03-15`,
        place_id: i % 2 === 0 ? 'plc_riverdale' : 'plc_oakton',
        summary: `Bulk summary ${i}`,
        severity_rank: (i % 5) + 1,
        participants: [{ person_id: i % 2 === 0 ? 'per_arthur' : 'per_henry', role: 'resident' }],
        sources: [{ source_id: 'src_1880', confidence: 'high' }],
      });
    }

    for (const mode of ['private', 'public'] as const) {
      const initial = compileState(base, mode, 400);

      const mutations: BundlePatchMutation[] = [];
      // 100 reordering event date edits
      for (let i = 0; i < 100; i += 1) {
        const orig = base.events[5 + i]!;
        mutations.push({
          revision_id: 401 + i,
          entity_type: 'event',
          entity_id: orig.id,
          action: 'update',
          after_json: {
            ...orig,
            edtf_date: `${1920 - (i % 50)}-07-01`,
          } as unknown as EntityPayload,
        });
      }
      // 100 kinship inserts
      for (let i = 0; i < 100; i += 1) {
        const edge: KinshipEdge = {
          from: `per_arthur`,
          relation: i % 3 === 0 ? 'parent' : i % 3 === 1 ? 'child' : 'spouse',
          to: `per_synth_${String(i).padStart(3, '0')}`,
        };
        mutations.push({
          revision_id: 501 + i,
          entity_type: 'kinship_edge',
          entity_id: deriveKinshipEdgeId(edge),
          action: 'create',
          after_json: edge as unknown as EntityPayload,
        });
      }
      // Multi-place updates (coordinates + parent) affecting shared residence anchor places
      mutations.push(
        {
          revision_id: 601,
          entity_type: 'place',
          entity_id: 'plc_oakton',
          action: 'update',
          after_json: {
            ...base.places[4]!,
            lat: 45.5,
            lng: -122.6,
            parent_id: 'plc_usa',
          } as unknown as EntityPayload,
        },
        {
          revision_id: 602,
          entity_type: 'place',
          entity_id: 'plc_riverdale',
          action: 'update',
          after_json: {
            ...base.places[3]!,
            name: 'Riverdale Historic',
            full_name: 'Riverdale Historic, Cedar County, Ohio, USA',
          } as unknown as EntityPayload,
        }
      );

      const patched = patchCompiledBundle(initial, mutations, TEST_CONFIG, mode, {
        generatedAt: FIXED_GENERATED_AT,
      });

      let expectedState = base;
      for (const m of mutations) {
        expectedState = applyMutationToRawState(expectedState, m);
      }
      const expected = compileState(expectedState, mode, 602);

      expect(patched).toEqual(expected);
    }
  });

  it('maintains compileArchive parity and valid eventsIdxById across mixed inserts, date edits, deletes, multi-mutations, and fallback batches', () => {
    const base = buildBaseState();
    for (let i = 0; i < 20; i += 1) {
      base.events.push({
        id: `evt_mix_${String(i).padStart(2, '0')}`,
        title: `Mixed event ${i}`,
        scope: 'personal',
        event_kind: 'point_event',
        category: 'other',
        edtf_date: `${1860 + i}-05-10`,
        place_id: 'plc_riverdale',
        summary: `Mixed summary ${i}`,
        severity_rank: (i % 4) + 1,
        participants: [{ person_id: 'per_arthur', role: 'subject' }],
        sources: [{ source_id: 'src_1880', confidence: 'high' }],
      });
    }

    const assertValidOnDemandEventsIndex = (bundle: ReturnType<typeof compileState>) => {
      const workState = createPatchWorkingState(bundle, TEST_CONFIG, bundle.meta.build_mode, {
        generatedAt: FIXED_GENERATED_AT,
      });
      const idxMap = workState.ensureEventsIndex(false);
      expect(idxMap.size).toBe(bundle.events.length);
      for (let i = 0; i < bundle.events.length; i += 1) {
        expect(idxMap.get(bundle.events[i]!.id)).toBe(i);
      }
    };

    for (const mode of ['private', 'public'] as const) {
      const initial = compileState(base, mode, 700);
      // Warm up initial bundle's eventsIdxById memo and snapshot its entries
      const initialWarmState = createPatchWorkingState(initial, TEST_CONFIG, mode, {
        generatedAt: FIXED_GENERATED_AT,
      });
      const initialEventsIdx = initialWarmState.ensureEventsIndex(false);
      const initialEventIdsSnapshot = initial.events.map((ev) => ev.id);
      const initialIdxSnapshot = new Map(initialEventsIdx);

      const ev0 = base.events.find((e) => e.id === 'evt_mix_00')!;
      const ev1 = base.events.find((e) => e.id === 'evt_mix_01')!;
      const ev2 = base.events.find((e) => e.id === 'evt_mix_02')!;
      const ev3 = base.events.find((e) => e.id === 'evt_mix_03')!;
      const ev4 = base.events.find((e) => e.id === 'evt_mix_04')!;

      const insertedEvent: RawEvent = {
        id: 'evt_mix_new_01',
        title: 'Newly inserted event',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'other',
        edtf_date: '1855-01-01',
        place_id: 'plc_oakton',
        summary: 'Initial inserted summary',
        severity_rank: 5,
        participants: [{ person_id: 'per_arthur', role: 'subject' }],
        sources: [{ source_id: 'src_1880', confidence: 'high' }],
      };

      const mutations: BundlePatchMutation[] = [
        // 1. Insert then update (date + summary)
        {
          revision_id: 701,
          entity_type: 'event',
          entity_id: insertedEvent.id,
          action: 'create',
          after_json: insertedEvent as unknown as EntityPayload,
        },
        {
          revision_id: 702,
          entity_type: 'event',
          entity_id: insertedEvent.id,
          action: 'update',
          after_json: {
            ...insertedEvent,
            edtf_date: '1875-06-15',
            summary: 'Updated after insert',
          } as unknown as EntityPayload,
        },
        // 2. Update date then delete
        {
          revision_id: 703,
          entity_type: 'event',
          entity_id: ev0.id,
          action: 'update',
          after_json: { ...ev0, edtf_date: '1910-01-01' } as unknown as EntityPayload,
        },
        {
          revision_id: 704,
          entity_type: 'event',
          entity_id: ev0.id,
          action: 'delete',
          after_json: null,
        },
        // 3. Delete then re-insert with new date
        {
          revision_id: 705,
          entity_type: 'event',
          entity_id: ev1.id,
          action: 'delete',
          after_json: null,
        },
        {
          revision_id: 706,
          entity_type: 'event',
          entity_id: ev1.id,
          action: 'create',
          after_json: {
            ...ev1,
            edtf_date: '1848-02-02',
            title: 'Re-inserted ev1',
          } as unknown as EntityPayload,
        },
        // 4. Update date then update summary-only (must remain dirty and merge properly)
        {
          revision_id: 707,
          entity_type: 'event',
          entity_id: ev2.id,
          action: 'update',
          after_json: { ...ev2, edtf_date: '' } as unknown as EntityPayload,
        },
        {
          revision_id: 708,
          entity_type: 'event',
          entity_id: ev2.id,
          action: 'update',
          after_json: {
            ...ev2,
            edtf_date: '',
            summary: 'Undated summary update',
          } as unknown as EntityPayload,
        },
        // 5. Update date then redact to null in public mode (assign to living person per_elena)
        {
          revision_id: 709,
          entity_type: 'event',
          entity_id: ev3.id,
          action: 'update',
          after_json: { ...ev3, edtf_date: '1899-12-31' } as unknown as EntityPayload,
        },
        {
          revision_id: 710,
          entity_type: 'event',
          entity_id: ev3.id,
          action: 'update',
          after_json: {
            ...ev3,
            edtf_date: '1990-04-01',
            participants: [{ person_id: 'per_elena', role: 'subject' }],
          } as unknown as EntityPayload,
        },
        // 6. Severity rank change at same date
        {
          revision_id: 711,
          entity_type: 'event',
          entity_id: ev4.id,
          action: 'update',
          after_json: { ...ev4, severity_rank: 10 } as unknown as EntityPayload,
        },
      ];

      const patched = patchCompiledBundle(initial, mutations, TEST_CONFIG, mode, {
        generatedAt: FIXED_GENERATED_AT,
        ...(mode === 'public' ? { livingNames: ['Elena Alder'] } : {}),
      });

      let expectedState = base;
      for (const m of mutations) {
        expectedState = applyMutationToRawState(expectedState, m);
      }
      const expected = compileState(expectedState, mode, 711);

      expect(patched).toEqual(expected);
      assertValidOnDemandEventsIndex(patched);

      // Verify previousBundle and its cached eventsIdxById memo were never mutated
      expect(initial.events.map((ev) => ev.id)).toEqual(initialEventIdsSnapshot);
      expect(initialEventsIdx).toEqual(initialIdxSnapshot);

      // Pure deletion batch keeps eventsIdxById warm and accurate
      const pureDeleteMutation: BundlePatchMutation[] = [
        {
          revision_id: 712,
          entity_type: 'event',
          entity_id: 'evt_mix_05',
          action: 'delete',
          after_json: null,
        },
      ];
      const afterDelete = patchCompiledBundle(patched, pureDeleteMutation, TEST_CONFIG, mode, {
        generatedAt: FIXED_GENERATED_AT,
        ...(mode === 'public' ? { livingNames: ['Elena Alder'] } : {}),
      });
      expectedState = applyMutationToRawState(expectedState, pureDeleteMutation[0]!);
      expect(afterDelete).toEqual(compileState(expectedState, mode, 712));
      assertValidOnDemandEventsIndex(afterDelete);

      // Fallback (>50% dirty) batch also preserves parity and accurate on-demand eventsIdxById
      const fallbackMutations: BundlePatchMutation[] = [];
      let revId = 713;
      for (const ev of expectedState.events) {
        fallbackMutations.push({
          revision_id: revId,
          entity_type: 'event',
          entity_id: ev.id,
          action: 'update',
          after_json: {
            ...ev,
            edtf_date: `${1820 + ((revId * 3) % 90)}-09-09`,
          } as unknown as EntityPayload,
        });
        revId += 1;
      }
      const afterFallback = patchCompiledBundle(afterDelete, fallbackMutations, TEST_CONFIG, mode, {
        generatedAt: FIXED_GENERATED_AT,
        ...(mode === 'public' ? { livingNames: ['Elena Alder'] } : {}),
      });
      for (const m of fallbackMutations) {
        expectedState = applyMutationToRawState(expectedState, m);
      }
      expect(afterFallback).toEqual(compileState(expectedState, mode, revId - 1));
      assertValidOnDemandEventsIndex(afterFallback);
    }
  });

  it('invalidates eventsIdxById lazily after reordering edits and rebuilds it once on demand for downstream reconcilers', () => {
    const base = buildBaseState();
    for (let i = 0; i < 12; i += 1) {
      base.events.push({
        id: `evt_warm_${String(i).padStart(2, '0')}`,
        title: `Warm index event ${i}`,
        scope: 'personal',
        event_kind: 'point_event',
        category: 'other',
        edtf_date: `${1870 + i}-04-01`,
        place_id: 'plc_riverdale',
        summary: `Warm summary ${i}`,
        severity_rank: 3,
        participants: [{ person_id: 'per_arthur', role: 'subject' }],
        sources: [{ source_id: 'src_1880', confidence: 'high' }],
      });
    }

    const initial = compileState(base, 'private', 800);
    // Warm up previousBundle's memo so we can also assert it is never mutated in place
    const prevWarmState = createPatchWorkingState(initial, TEST_CONFIG, 'private', {
      generatedAt: FIXED_GENERATED_AT,
    });
    const prevIdxMap = prevWarmState.ensureEventsIndex(false);
    const prevIdxSnapshot = new Map(prevIdxMap);

    const targetEvent = base.events.find((e) => e.id === 'evt_warm_08')!;
    const arthur = base.people.find((p) => p.id === 'per_arthur')!;

    const state = createPatchWorkingState(initial, TEST_CONFIG, 'private', {
      generatedAt: FIXED_GENERATED_AT,
    });
    // Trigger reordering event edit, person rename (for reconcileAffectedMedia), and media update (for reconcileEventHeroPhotos)
    state.mediaMutated = true;
    applyPatchMutation(state, {
      revision_id: 801,
      entity_type: 'event',
      entity_id: targetEvent.id,
      action: 'update',
      after_json: {
        ...targetEvent,
        edtf_date: '1851-01-01',
      } as unknown as EntityPayload,
    });
    applyPatchMutation(state, {
      revision_id: 802,
      entity_type: 'person',
      entity_id: arthur.id,
      action: 'update',
      after_json: {
        ...arthur,
        full_name: 'Arthur J. Alder',
      } as unknown as EntityPayload,
    });

    expect(state.dirtyOrderEventIds.has(targetEvent.id)).toBe(true);
    expect(state.affectedMediaEventIds.has(targetEvent.id)).toBe(true);
    expect(state.renamedPersonIds.has(arthur.id)).toBe(true);

    state.finalizeCollections();
    expect(state.dirtyOrderEventIds.size).toBe(0);

    // Lazily invalidated after finalizeCollections(); previousBundle's memo stays untouched
    const memoAfterFinalize = state.buildDerivedMemo();
    expect(memoAfterFinalize.eventsIdxById).toBeNull();
    expect(prevIdxMap).toEqual(prevIdxSnapshot);

    // First downstream reconciler rebuilds eventsIdxById once on demand
    reconcileAffectedMedia(state);
    const rebuiltIdxMap = state.buildDerivedMemo().eventsIdxById;
    expect(rebuiltIdxMap).not.toBeNull();
    expect(rebuiltIdxMap).not.toBe(prevIdxMap);
    expect(rebuiltIdxMap!.size).toBe(state.events.length);
    for (let i = 0; i < state.events.length; i += 1) {
      expect(rebuiltIdxMap!.get(state.events[i]!.id)).toBe(i);
    }

    // Subsequent downstream reconcilers reuse the exact same Map instance without rebuilding
    reconcilePersonAndEventDerivedStats(state);
    expect(state.buildDerivedMemo().eventsIdxById).toBe(rebuiltIdxMap);
  });

  it('matches compileArchiveDual on primary_place_id tie-breaking, duplicate participants, multi-mutation sequences, and newly-living redactions', () => {
    const base = buildBaseState();
    // Add a deceased person with 4 events: [plc_riverdale, plc_oakton, plc_oakton, plc_riverdale]
    // Under single-pass nextCount > bestCount tie-breaking, plc_oakton reaches 2 first -> primary_place_id = plc_oakton.
    base.people.push(
      {
        id: 'per_tie',
        slug: 'clara-tie',
        full_name: 'Clara Tie',
        given_name: 'Clara',
        surname: 'Tie',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'extended',
        birth_edtf: '1850-01-01',
        death_edtf: '1920-01-01',
        portrait_url: null,
      },
      {
        id: 'per_solo',
        slug: 'solo-person',
        full_name: 'Solo Person',
        given_name: 'Solo',
        surname: 'Person',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'extended',
        birth_edtf: '1860-01-01',
        death_edtf: '1930-01-01',
        portrait_url: null,
      },
      {
        id: 'per_newly_living',
        slug: 'morgan-newly',
        full_name: 'Morgan Newly',
        given_name: 'Morgan',
        surname: 'Newly',
        alt_names: [],
        sex: 'U',
        is_living: false,
        lineage_group: 'extended',
        birth_edtf: '1900-01-01',
        death_edtf: '1950-01-01',
        portrait_url: null,
      }
    );

    const tieEvents: RawEvent[] = [
      {
        id: 'evt_tie_1',
        title: 'Tie event 1',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'other',
        edtf_date: '1870-01-01',
        place_id: 'plc_riverdale',
        summary: 'Riverdale 1',
        severity_rank: 3,
        // Duplicate participant ID must not double-count
        participants: [
          { person_id: 'per_tie', role: 'subject' },
          { person_id: 'per_tie', role: 'witness' },
        ],
        sources: [{ source_id: 'src_1880', confidence: 'high' }],
      },
      {
        id: 'evt_tie_2',
        title: 'Tie event 2',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'other',
        edtf_date: '1875-01-01',
        place_id: 'plc_oakton',
        summary: 'Oakton 1',
        severity_rank: 3,
        participants: [{ person_id: 'per_tie', role: 'subject' }],
        sources: [{ source_id: 'src_1880', confidence: 'high' }],
      },
      {
        id: 'evt_tie_3',
        title: 'Tie event 3',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'other',
        edtf_date: '1880-01-01',
        place_id: 'plc_oakton',
        summary: 'Oakton 2',
        severity_rank: 3,
        participants: [{ person_id: 'per_tie', role: 'subject' }],
        sources: [{ source_id: 'src_1880', confidence: 'high' }],
      },
      {
        id: 'evt_tie_4',
        title: 'Tie event 4',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'other',
        edtf_date: '1885-01-01',
        place_id: 'plc_riverdale',
        summary: 'Riverdale 2',
        severity_rank: 3,
        participants: [{ person_id: 'per_tie', role: 'subject' }],
        sources: [{ source_id: 'src_1880', confidence: 'high' }],
      },
      {
        id: 'evt_tie_no_place',
        title: 'Tie event no place',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'other',
        edtf_date: '1882-01-01',
        place_id: null,
        summary: 'No place',
        severity_rank: 3,
        participants: [{ person_id: 'per_tie', role: 'subject' }],
        sources: [{ source_id: 'src_1880', confidence: 'high' }],
      },
      {
        id: 'evt_solo_1',
        title: 'Solo event',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'other',
        edtf_date: '1888-01-01',
        place_id: 'plc_riverdale',
        summary: 'Solo',
        severity_rank: 3,
        participants: [{ person_id: 'per_solo', role: 'subject' }],
        sources: [{ source_id: 'src_1880', confidence: 'high' }],
      },
      {
        id: 'evt_newly_living_1',
        title: 'Newly living event',
        scope: 'personal',
        event_kind: 'residence_anchor',
        category: 'residence',
        edtf_date: '1920-01-01',
        place_id: 'plc_oakton',
        summary: 'Morgan Newly lived in Oakton',
        severity_rank: 3,
        participants: [
          { person_id: 'per_newly_living', role: 'subject' },
          { person_id: 'per_arthur', role: 'witness' },
        ],
        sources: [{ source_id: 'src_1880', confidence: 'high' }],
      },
    ];
    base.events.push(...tieEvents);

    for (const mode of ['private', 'public'] as const) {
      const initial = compileState(base, mode, 900);
      expect(initial.people.find((p) => p.id === 'per_tie')?.primary_place_id).toBe('plc_oakton');

      // Step 1: Reorder evt_tie_4 earlier (1872) so sequence becomes [riverdale, riverdale, oakton, oakton]
      // -> flips primary_place_id tie winner from plc_oakton to plc_riverdale!
      // Also test sort-order-only edit with place_id: null and event_count <= 1 (per_solo).
      const step1Mutations: BundlePatchMutation[] = [
        {
          revision_id: 901,
          entity_type: 'event',
          entity_id: 'evt_tie_4',
          action: 'update',
          after_json: {
            ...tieEvents[3]!,
            edtf_date: '1872-01-01',
          } as unknown as EntityPayload,
        },
        {
          revision_id: 902,
          entity_type: 'event',
          entity_id: 'evt_tie_no_place',
          action: 'update',
          after_json: {
            ...tieEvents[4]!,
            edtf_date: '1865-01-01',
          } as unknown as EntityPayload,
        },
        {
          revision_id: 903,
          entity_type: 'event',
          entity_id: 'evt_solo_1',
          action: 'update',
          after_json: {
            ...tieEvents[5]!,
            edtf_date: '1861-01-01',
          } as unknown as EntityPayload,
        },
      ];

      let expectedState = base;
      for (const m of step1Mutations) {
        expectedState = applyMutationToRawState(expectedState, m);
      }
      const step1Patched = patchCompiledBundle(initial, step1Mutations, TEST_CONFIG, mode, {
        generatedAt: FIXED_GENERATED_AT,
        ...(mode === 'public' ? { livingNames: ['Elena Alder'] } : {}),
      });
      const step1Expected = compileState(expectedState, mode, 903);
      expect(step1Patched).toEqual(step1Expected);
      expect(step1Patched.people.find((p) => p.id === 'per_tie')?.primary_place_id).toBe('plc_riverdale');

      // Step 2: Reorder evt_tie_3 to 1882 (does not change tie winner) + create-update-delete sequence on same event
      const tempEvent: RawEvent = {
        id: 'evt_temp_cud',
        title: 'Temp CUD',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'other',
        edtf_date: '1868-01-01',
        place_id: 'plc_oakton',
        summary: 'Temp',
        severity_rank: 3,
        participants: [{ person_id: 'per_tie', role: 'subject' }],
        sources: [{ source_id: 'src_1880', confidence: 'high' }],
      };
      const step2Mutations: BundlePatchMutation[] = [
        {
          revision_id: 904,
          entity_type: 'event',
          entity_id: 'evt_tie_3',
          action: 'update',
          after_json: {
            ...tieEvents[2]!,
            edtf_date: '1882-01-01',
          } as unknown as EntityPayload,
        },
        {
          revision_id: 905,
          entity_type: 'event',
          entity_id: tempEvent.id,
          action: 'create',
          after_json: tempEvent as unknown as EntityPayload,
        },
        {
          revision_id: 906,
          entity_type: 'event',
          entity_id: tempEvent.id,
          action: 'update',
          after_json: {
            ...tempEvent,
            edtf_date: '1890-01-01',
            place_id: 'plc_riverdale',
          } as unknown as EntityPayload,
        },
        {
          revision_id: 907,
          entity_type: 'event',
          entity_id: tempEvent.id,
          action: 'delete',
          after_json: null,
        },
      ];
      for (const m of step2Mutations) {
        expectedState = applyMutationToRawState(expectedState, m);
      }
      const step2Patched = patchCompiledBundle(step1Patched, step2Mutations, TEST_CONFIG, mode, {
        generatedAt: FIXED_GENERATED_AT,
        ...(mode === 'public' ? { livingNames: ['Elena Alder'] } : {}),
      });
      expect(step2Patched).toEqual(compileState(expectedState, mode, 907));

      // Step 3: Newly-living redaction (per_newly_living becomes living) must keep eventsByPersonId and counts in sync
      const newlyLivingPerson = expectedState.people.find((p) => p.id === 'per_newly_living')!;
      const step3Mutations: BundlePatchMutation[] = [
        {
          revision_id: 908,
          entity_type: 'person',
          entity_id: 'per_newly_living',
          action: 'update',
          after_json: {
            ...newlyLivingPerson,
            birth_edtf: '1995-01-01',
            death_edtf: '',
            is_living: true,
          } as unknown as EntityPayload,
        },
      ];
      expectedState = applyMutationToRawState(expectedState, step3Mutations[0]!);
      const step3Patched = patchCompiledBundle(step2Patched, step3Mutations, TEST_CONFIG, mode, {
        generatedAt: FIXED_GENERATED_AT,
        ...(mode === 'public' ? { livingNames: ['Elena Alder', 'Morgan Newly'] } : {}),
      });
      expect(step3Patched).toEqual(compileState(expectedState, mode, 908));
    }
  });

  it('does not rebuild eventsIdxById or scan unrelated events on warm reordering patches and never mutates previousBundle memos', () => {
    const base = buildBaseState();
    for (let i = 0; i < 30; i += 1) {
      base.events.push({
        id: `evt_reg_${String(i).padStart(2, '0')}`,
        title: `Regression event ${i}`,
        scope: 'personal',
        event_kind: 'point_event',
        category: 'other',
        edtf_date: `${1850 + i}-03-15`,
        place_id: i % 2 === 0 ? 'plc_riverdale' : 'plc_oakton',
        summary: `Regression summary ${i}`,
        severity_rank: 3,
        participants: [{ person_id: i < 4 ? 'per_arthur' : 'per_unrelated', role: 'subject' }],
        sources: [{ source_id: 'src_1880', confidence: 'high' }],
      });
    }
    base.people.push({
      id: 'per_unrelated',
      slug: 'sidney-unrelated',
      full_name: 'Sidney Unrelated',
      given_name: 'Sidney',
      surname: 'Unrelated',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'extended',
      birth_edtf: '1840-01-01',
      death_edtf: '1910-01-01',
      portrait_url: null,
    });

    const initial = compileState(base, 'private', 1000);
    // Warm up previousBundle's memo maps and take snapshots
    const prevWarmState = createPatchWorkingState(initial, TEST_CONFIG, 'private', {
      generatedAt: FIXED_GENERATED_AT,
    });
    const prevEventsIdx = prevWarmState.ensureEventsIndex(false);
    const prevEventsByPerson = prevWarmState.ensureEventsByPersonId();
    const prevEventsIdxSnapshot = new Map(prevEventsIdx);
    const prevArthurEventsRef = prevEventsByPerson.get('per_arthur')!;
    const prevArthurEventIdsSnapshot = prevArthurEventsRef.map((e) => `${e.id}:${e.edtf_date}`);
    const prevUnrelatedEventsRef = prevEventsByPerson.get('per_unrelated')!;
    const prevUnrelatedEventIdsSnapshot = prevUnrelatedEventsRef.map((e) => `${e.id}:${e.edtf_date}`);

    const targetEv = base.events.find((e) => e.id === 'evt_reg_02')!;
    const reorderMutation: BundlePatchMutation = {
      revision_id: 1001,
      entity_type: 'event',
      entity_id: targetEv.id,
      action: 'update',
      after_json: {
        ...targetEv,
        edtf_date: '1845-01-01',
      } as unknown as EntityPayload,
    };

    // 1. Verify via working state that reconcileEventCounts never iterates state.events when warm
    const state = createPatchWorkingState(initial, TEST_CONFIG, 'private', {
      generatedAt: FIXED_GENERATED_AT,
    });
    applyPatchMutation(state, reorderMutation);
    state.finalizeCollections();
    expect(state.buildDerivedMemo().eventsIdxById).toBeNull();
    expect(state.hasWarmEventsByPersonId()).toBe(true);

    let eventsGetterReadsDuringReconcile = 0;
    const proxiedState = new Proxy(state, {
      get(target, prop, receiver) {
        if (prop === 'events') {
          eventsGetterReadsDuringReconcile += 1;
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    reconcilePersonAndEventDerivedStats(proxiedState);
    expect(eventsGetterReadsDuringReconcile).toBe(0);
    expect(state.buildDerivedMemo().eventsIdxById).toBeNull();

    // 2. Verify end-to-end patchCompiledBundle leaves eventsIdxById null and never mutates previousBundle memos
    const patched = patchCompiledBundle(initial, [reorderMutation], TEST_CONFIG, 'private', {
      generatedAt: FIXED_GENERATED_AT,
    });
    const patchedMemo = createPatchWorkingState(patched, TEST_CONFIG, 'private', {
      generatedAt: FIXED_GENERATED_AT,
    }).buildDerivedMemo();
    expect(patchedMemo.eventsIdxById).toBeNull();
    expect(patchedMemo.eventsByPersonId).not.toBeNull();
    expect(patchedMemo.eventsByPersonId).not.toBe(prevEventsByPerson);
    // Unrelated person's array can be structurally shared, while Arthur's array is cloned
    expect(patchedMemo.eventsByPersonId!.get('per_arthur')).not.toBe(prevArthurEventsRef);

    // previousBundle's memo maps and arrays are completely untouched
    expect(prevEventsIdx).toEqual(prevEventsIdxSnapshot);
    expect(prevEventsByPerson.get('per_arthur')).toBe(prevArthurEventsRef);
    expect(prevArthurEventsRef.map((e) => `${e.id}:${e.edtf_date}`)).toEqual(prevArthurEventIdsSnapshot);
    expect(prevEventsByPerson.get('per_unrelated')).toBe(prevUnrelatedEventsRef);
    expect(prevUnrelatedEventsRef.map((e) => `${e.id}:${e.edtf_date}`)).toEqual(
      prevUnrelatedEventIdsSnapshot
    );
  });
});
