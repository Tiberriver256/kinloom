import type { ArchiveBundle, Narrative, Person } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { parseNarrativeAudioDeepLink, resolveNarrativeAudioTrackFromBundle } from './narrativeAudioShare.js';

function makePerson(overrides: Partial<Person>): Person {
  return {
    id: 'per_dec',
    slug: 'clara-alder',
    full_name: 'Clara Alder',
    given_name: 'Clara',
    surname: 'Alder',
    is_living: false,
    birth_edtf: '1855',
    death_edtf: '1930',
    birth_year: 1855,
    death_year: 1930,
    confidence: 'confirmed',
    event_count: 0,
    media_count: 0,
    primary_place_id: null,
    ...overrides,
  } as Person;
}

function makeNarrative(overrides: Partial<Narrative>): Narrative {
  return {
    id: 'nar_1',
    slug: 'clara-story',
    title: 'Story of Clara Alder',
    kind: 'family_story',
    body_md: 'Body text',
    person_ids: ['per_dec'],
    source_ids: [],
    extensions: {
      narrative_audio: {
        file: '/media/clara.mp3',
        duration_seconds: 120,
      },
    },
    ...overrides,
  } as Narrative;
}

function makeBundle(people: readonly Person[], narratives: readonly Narrative[]): ArchiveBundle {
  return {
    meta: {
      generated_at: '2026-06-01T00:00:00Z',
      build_mode: 'public',
      counts: {
        people: people.length,
        living_redacted: 0,
        places: 0,
        events: 0,
        residence_spans: 0,
        sources: 0,
        media: 0,
        narratives: narratives.length,
      },
    },
    people: [...people],
    places: [],
    events: [],
    sources: [],
    media: [],
    narratives: [...narratives],
    kinship: [],
    residence_spans: [],
    place_ancestors: {},
  };
}

describe('narrativeAudioShare hardening', () => {
  it('clamps huge finite ?t= deep-link timestamps to 86400 seconds', () => {
    expect(parseNarrativeAudioDeepLink('?audio=clara-story&t=1e300')).toEqual({
      audio: 'clara-story',
      timeSeconds: 86_400,
    });
    expect(parseNarrativeAudioDeepLink('?audio=clara-story&t=-5')).toEqual({
      audio: 'clara-story',
      timeSeconds: 0,
    });
    expect(parseNarrativeAudioDeepLink('?audio=clara-story&t=42.9')).toEqual({
      audio: 'clara-story',
      timeSeconds: 42,
    });
  });

  it('scrubs living names from narrative titles, excludes research_note, and fails closed on missing person IDs', () => {
    const deceased = makePerson({ id: 'per_dec', full_name: 'Clara Alder', slug: 'clara-alder' });
    const living = makePerson({
      id: 'per_liv',
      full_name: 'Sidney Jones',
      slug: 'sidney-jones',
      is_living: true,
      birth_edtf: '1992',
      death_edtf: '',
      birth_year: 1992,
      death_year: null,
    });

    const scrubbedTrack = resolveNarrativeAudioTrackFromBundle({
      bundle: makeBundle(
        [deceased, living],
        [
          makeNarrative({
            slug: 'title-mentions-living',
            title: 'Memories of Clara Alder and Sidney Jones',
            subject_person_id: 'per_dec',
            person_ids: ['per_dec'],
          }),
        ]
      ),
      baseUrl: '/',
      audioParam: 'title-mentions-living',
    });
    expect(scrubbedTrack?.narrativeTitle).toBe('Memories of Clara Alder and Living');

    const researchNoteTrack = resolveNarrativeAudioTrackFromBundle({
      bundle: makeBundle(
        [deceased],
        [makeNarrative({ slug: 'note-audio', kind: 'research_note', person_ids: ['per_dec'] })]
      ),
      baseUrl: '/',
      audioParam: 'note-audio',
    });
    expect(researchNoteTrack).toBeNull();

    const missingSubjectTrack = resolveNarrativeAudioTrackFromBundle({
      bundle: makeBundle(
        [deceased],
        [
          makeNarrative({
            slug: 'missing-subject',
            subject_person_id: 'per_redacted_missing',
            person_ids: ['per_dec'],
          }),
        ]
      ),
      baseUrl: '/',
      audioParam: 'missing-subject',
    });
    expect(missingSubjectTrack).toBeNull();

    const missingLinkedTrack = resolveNarrativeAudioTrackFromBundle({
      bundle: makeBundle(
        [deceased],
        [makeNarrative({ slug: 'missing-linked', person_ids: ['per_dec', 'per_missing'] })]
      ),
      baseUrl: '/',
      audioParam: 'missing-linked',
    });
    expect(missingLinkedTrack).toBeNull();
  });
});
