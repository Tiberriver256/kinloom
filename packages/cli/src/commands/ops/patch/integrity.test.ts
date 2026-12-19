import {
  type KinshipEdge,
  type MediaItem,
  MediaItemSchema,
  type Narrative,
  NarrativeSchema,
  type Place,
  PlaceSchema,
  type RawEvent,
  RawEventSchema,
  type RawPerson,
  RawPersonSchema,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { CliValidationError } from '../../../errors.js';
import { type ArchiveReferentialIntegrityInput, validateArchiveReferentialIntegrity } from './integrity.js';

function makePerson(id: string): RawPerson {
  return RawPersonSchema.parse({
    id,
    slug: id,
    full_name: `Sidney ${id}`,
    given_name: 'Sidney',
    surname: id,
    alt_names: [],
    sex: 'U',
    is_living: false,
    birth_edtf: '1880',
    death_edtf: '1950',
  });
}

function makePlace(id: string, parentId?: string): Place {
  return PlaceSchema.parse({
    id,
    slug: id,
    name: `Place ${id}`,
    full_name: `Place ${id}`,
    place_type: 'town',
    parent_id: parentId ?? null,
    lat: 41.8781,
    lng: -87.6298,
  });
}

function makeEvent(overrides: Partial<RawEvent> = {}): RawEvent {
  return RawEventSchema.parse({
    id: 'ev-1',
    title: 'Birth of Sidney',
    type: 'birth',
    scope: 'personal',
    event_kind: 'point_event',
    date_edtf: '1880',
    place_id: 'pl-1',
    participants: [{ person_id: 'p-1', role: 'principal' }],
    sources: [{ source_id: 'src-1', confidence: 'high' }],
    ...overrides,
  });
}

function makeMedia(overrides: Partial<MediaItem> = {}): MediaItem {
  return MediaItemSchema.parse({
    id: 'med-1',
    kind: 'family_photo',
    file: 'media/photo-1.jpg',
    caption: 'Synthetic family photo',
    person_id: 'p-1',
    person_ids: ['p-1'],
    event_id: 'ev-1',
    source_id: 'src-1',
    ...overrides,
  });
}

function makeNarrative(overrides: Partial<Narrative> = {}): Narrative {
  return NarrativeSchema.parse({
    id: 'nar-1',
    slug: 'synthetic-story',
    title: 'Synthetic Story',
    body_md: 'Short note [^src-1].',
    subject_person_id: 'p-1',
    person_ids: ['p-1'],
    place_ids: ['pl-1'],
    event_ids: ['ev-1'],
    source_ids: ['src-1'],
    ...overrides,
  });
}

function makeBaseInput(
  overrides: Partial<ArchiveReferentialIntegrityInput> = {}
): ArchiveReferentialIntegrityInput {
  const p1 = makePerson('p-1');
  const p2 = makePerson('p-2');
  const ev1 = makeEvent();
  const med1 = makeMedia();
  const nar1 = makeNarrative();
  const edge: KinshipEdge = { from: 'p-1', to: 'p-2', relation: 'parent' };

  return {
    events: [ev1],
    kinship: [edge],
    media: [med1],
    allMedia: [med1],
    narratives: [nar1],
    peopleById: new Map([
      [p1.id, p1],
      [p2.id, p2],
    ]),
    placeIds: new Set(['pl-1']),
    sourceIds: new Set(['src-1']),
    eventsById: new Map([[ev1.id, ev1]]),
    ...overrides,
  };
}

describe('patch/integrity validateArchiveReferentialIntegrity', () => {
  it('passes for a fully consistent archive', () => {
    expect(() =>
      validateArchiveReferentialIntegrity(
        makeBaseInput({
          places: [makePlace('pl-1')],
          validateCitations: true,
        })
      )
    ).not.toThrow();
  });

  it('validates place.parent_id only when places is provided', () => {
    const brokenPlace = makePlace('pl-1', 'pl-missing');
    expect(() => validateArchiveReferentialIntegrity(makeBaseInput())).not.toThrow();
    expect(() => validateArchiveReferentialIntegrity(makeBaseInput({ places: [brokenPlace] }))).toThrow(
      CliValidationError
    );
    expect(() => validateArchiveReferentialIntegrity(makeBaseInput({ places: [brokenPlace] }))).toThrow(
      "Place 'pl-1' references missing parent_id 'pl-missing'."
    );
  });

  it('rejects missing event place_id, participant person_id, and source_id', () => {
    expect(() =>
      validateArchiveReferentialIntegrity(makeBaseInput({ events: [makeEvent({ place_id: 'pl-missing' })] }))
    ).toThrow("Event 'ev-1' references missing place_id 'pl-missing'.");

    expect(() =>
      validateArchiveReferentialIntegrity(
        makeBaseInput({
          events: [makeEvent({ participants: [{ person_id: 'p-missing', role: 'principal' }] })],
        })
      )
    ).toThrow("Event 'ev-1' references missing person_id 'p-missing'.");

    expect(() =>
      validateArchiveReferentialIntegrity(
        makeBaseInput({
          events: [makeEvent({ sources: [{ source_id: 'src-missing', confidence: 'high' }] })],
        })
      )
    ).toThrow("Event 'ev-1' references missing source_id 'src-missing'.");
  });

  it('rejects missing kinship from and to person IDs', () => {
    expect(() =>
      validateArchiveReferentialIntegrity(
        makeBaseInput({ kinship: [{ from: 'p-missing', to: 'p-2', relation: 'parent' }] })
      )
    ).toThrow("Kinship edge references missing 'from' person 'p-missing'.");

    expect(() =>
      validateArchiveReferentialIntegrity(
        makeBaseInput({ kinship: [{ from: 'p-1', to: 'p-missing', relation: 'parent' }] })
      )
    ).toThrow("Kinship edge references missing 'to' person 'p-missing'.");
  });

  it('rejects missing media person_id, event_id, source_id, and duplicate normalized media paths', () => {
    expect(() =>
      validateArchiveReferentialIntegrity(
        makeBaseInput({ media: [makeMedia({ person_id: 'p-missing', person_ids: ['p-missing'] })] })
      )
    ).toThrow("Media 'med-1' references missing person_id 'p-missing'.");

    expect(() =>
      validateArchiveReferentialIntegrity(makeBaseInput({ media: [makeMedia({ event_id: 'ev-missing' })] }))
    ).toThrow("Media 'med-1' references missing event_id 'ev-missing'.");

    expect(() =>
      validateArchiveReferentialIntegrity(makeBaseInput({ media: [makeMedia({ source_id: 'src-missing' })] }))
    ).toThrow("Media 'med-1' references missing source_id 'src-missing'.");

    expect(() =>
      validateArchiveReferentialIntegrity(
        makeBaseInput({
          allMedia: [
            makeMedia({ id: 'med-1', file: 'media/photo.jpg' }),
            makeMedia({ id: 'med-2', file: './media/photo.jpg' }),
          ],
        })
      )
    ).toThrow("Duplicate media file path 'media/photo.jpg' shared by media IDs: med-1, med-2.");
  });

  it('rejects missing narrative references and optional citation errors', () => {
    expect(() =>
      validateArchiveReferentialIntegrity(
        makeBaseInput({ narratives: [makeNarrative({ subject_person_id: 'p-missing' })] })
      )
    ).toThrow("Narrative 'nar-1' references missing subject_person_id 'p-missing'.");

    expect(() =>
      validateArchiveReferentialIntegrity(
        makeBaseInput({ narratives: [makeNarrative({ person_ids: ['p-missing'] })] })
      )
    ).toThrow("Narrative 'nar-1' references missing person_id 'p-missing'.");

    expect(() =>
      validateArchiveReferentialIntegrity(
        makeBaseInput({ narratives: [makeNarrative({ place_ids: ['pl-missing'] })] })
      )
    ).toThrow("Narrative 'nar-1' references missing place_id 'pl-missing'.");

    expect(() =>
      validateArchiveReferentialIntegrity(
        makeBaseInput({ narratives: [makeNarrative({ event_ids: ['ev-missing'] })] })
      )
    ).toThrow("Narrative 'nar-1' references missing event_id 'ev-missing'.");

    expect(() =>
      validateArchiveReferentialIntegrity(
        makeBaseInput({ narratives: [makeNarrative({ source_ids: ['src-missing'] })] })
      )
    ).toThrow("Narrative 'nar-1' references missing source_id 'src-missing'.");

    const badCitationNarrative = makeNarrative({ body_md: 'See [^src-missing].' });
    expect(() =>
      validateArchiveReferentialIntegrity(
        makeBaseInput({ narratives: [badCitationNarrative], validateCitations: false })
      )
    ).not.toThrow();

    expect(() =>
      validateArchiveReferentialIntegrity(
        makeBaseInput({ narratives: [badCitationNarrative], validateCitations: true })
      )
    ).toThrow(CliValidationError);
  });
});
