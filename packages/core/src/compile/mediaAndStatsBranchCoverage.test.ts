import { describe, expect, it } from 'vitest';
import type { ArchiveEvent, MediaItem, Person, RawPerson } from '../schemas/entities.js';
import {
  compileAndAttachMedia,
  compilePeopleSummaries,
  compilePeopleSummariesInPlace,
} from './mediaAndStats.js';

function makeRawPerson(id: string, overrides: Partial<RawPerson> = {}): RawPerson {
  return {
    id,
    slug: id,
    full_name: `Person ${id}`,
    surname: 'Stout',
    birth_edtf: '1850',
    death_edtf: '1920',
    is_living: false,
    portrait_url: null,
    ...overrides,
  } as unknown as RawPerson;
}

function makeEvent(
  id: string,
  participants: Array<{ person_id: string; role?: string }>,
  placeId: string | null = null
): ArchiveEvent {
  return {
    id,
    title: `Event ${id}`,
    edtf_date: '1880',
    place_id: placeId,
    participants: participants.map((p) => ({ person_id: p.person_id, role: p.role ?? 'subject' })),
    photo_url: null,
  } as unknown as ArchiveEvent;
}

function makeMedia(id: string, overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id,
    kind: 'portrait',
    file: `/media/${id}.jpg`,
    caption: `Caption ${id}`,
    person_id: null,
    person_ids: [],
    event_id: null,
    ...overrides,
  } as unknown as MediaItem;
}

describe('mediaAndStats behavioral branch coverage', () => {
  it('computes people summaries both immutably and in-place across 0, 1, 2, and 3+ participant events', () => {
    const p0 = makeRawPerson('p0');
    const p1 = makeRawPerson('p1');
    const p2 = makeRawPerson('p2');
    const p3 = makeRawPerson('p3');

    const events: ArchiveEvent[] = [
      makeEvent('e-empty', [], 'pl1'),
      makeEvent('e-one', [{ person_id: 'p1' }], 'pl1'),
      makeEvent('e-two-same', [{ person_id: 'p2' }, { person_id: 'p2' }], null),
      makeEvent('e-two-diff', [{ person_id: 'p2' }, { person_id: 'p3' }], 'pl2'),
      makeEvent('e-three-1', [{ person_id: 'p3' }, { person_id: 'p3' }, { person_id: 'p1' }], 'pl3'),
      makeEvent('e-three-2', [{ person_id: 'p3' }, { person_id: 'p1' }, { person_id: 'p2' }], 'pl3'),
    ];

    const immutable = compilePeopleSummaries([p0, p1, p2, p3], events);
    expect(immutable.find((p) => p.id === 'p0')?.event_count).toBe(0);
    expect(immutable.find((p) => p.id === 'p1')?.primary_place_id).toBe('pl3');
    expect(immutable.find((p) => p.id === 'p3')?.primary_place_id).toBe('pl3');

    const mutableInput = [makeRawPerson('p1'), makeRawPerson('p2')];
    const inPlace = compilePeopleSummariesInPlace(mutableInput, [
      makeEvent('e1', [{ person_id: 'p1' }], 'plA'),
      makeEvent('e2', [{ person_id: 'p2' }], null),
      makeEvent('e3', [{ person_id: 'p2' }], 'plB'),
    ]);
    expect(inPlace).toBe(mutableInput);
    expect(inPlace[0]?.primary_place_id).toBe('plA');
    expect(inPlace[1]?.primary_place_id).toBe('plB');
  });

  it('handles fast-path media attachment, living stripping, event hero photos, and overlay/hook path', () => {
    const living = {
      ...makeRawPerson('p-liv', { is_living: true, portrait_url: '/media/liv.jpg' }),
      birth_year: 1990,
      death_year: null,
      event_count: 0,
      media_count: 0,
      primary_place_id: null,
    } as unknown as Person;
    const deceased = {
      ...makeRawPerson('p-dec'),
      birth_year: 1850,
      death_year: 1920,
      event_count: 0,
      media_count: 0,
      primary_place_id: null,
    } as unknown as Person;

    const emptyRes = compileAndAttachMedia({
      compiledPeople: [living, deceased],
      sortedEvents: [],
      peopleById: new Map([
        ['p-liv', living],
        ['p-dec', deceased],
      ]),
      eventsById: new Map(),
      livingIds: new Set(['p-liv']),
      stripLivingPortraits: true,
      media: [],
    });
    expect(emptyRes).toEqual([]);
    expect(living.portrait_url).toBeNull();

    const evLiving = makeEvent('ev-liv', [{ person_id: 'p-liv' }]);
    const evDec = makeEvent('ev-dec', [{ person_id: 'p-dec' }]);
    const evAlreadyHasPhoto = {
      ...makeEvent('ev-has', [{ person_id: 'p-dec' }]),
      photo_url: '/media/existing.jpg',
    };

    const fastMedia = compileAndAttachMedia({
      compiledPeople: [living, deceased],
      sortedEvents: [evLiving, evDec, evAlreadyHasPhoto],
      peopleById: new Map([
        ['p-liv', living],
        ['p-dec', deceased],
      ]),
      eventsById: new Map([
        ['ev-liv', evLiving],
        ['ev-dec', evDec],
        ['ev-has', evAlreadyHasPhoto],
      ]),
      livingIds: new Set(['p-liv']),
      stripLivingPortraits: true,
      media: [
        makeMedia('m-blocked-living', { person_id: 'p-liv' }),
        makeMedia('m-blocked-event', { kind: 'family_photo', event_id: 'ev-liv', person_id: 'p-dec' }),
        makeMedia('m-portrait', { kind: 'portrait', person_id: 'p-dec' }),
        makeMedia('m-portrait', { kind: 'portrait', person_id: 'p-dec' }),
        makeMedia('m-ev-photo', { kind: 'family_photo', event_id: 'ev-dec', caption: 'Homestead' }),
        makeMedia('m-no-file', { kind: 'family_photo', file: '' }),
      ],
    });
    expect(fastMedia.length).toBe(2);
    expect(deceased.portrait_url).toBe('/media/m-portrait.jpg');
    expect(evDec.photo_url).toBe('/media/m-ev-photo.jpg');
    expect(evDec.photo_placeholder_caption).toBe('Homestead');

    const dec2 = {
      ...makeRawPerson('p-dec2'),
      birth_year: 1840,
      death_year: 1910,
      event_count: 0,
      media_count: 0,
      primary_place_id: null,
    } as unknown as Person;
    const liv2 = {
      ...makeRawPerson('p-liv2', { is_living: true, portrait_url: '/media/l2.jpg' }),
      birth_year: 2000,
      death_year: null,
      event_count: 0,
      media_count: 0,
      primary_place_id: null,
    } as unknown as Person;
    const evOverlay = makeEvent('ev-ov', [{ person_id: 'p-dec2' }]);
    const evManual = makeEvent('ev-man', [{ person_id: 'p-dec2' }]);
    const evLiv2 = makeEvent('ev-liv2', [{ person_id: 'p-liv2' }]);

    const overlayMedia = compileAndAttachMedia({
      compiledPeople: [dec2, liv2],
      sortedEvents: [evOverlay, evManual, evLiv2],
      peopleById: new Map([
        ['p-dec2', dec2],
        ['p-liv2', liv2],
      ]),
      eventsById: new Map([
        ['ev-ov', evOverlay],
        ['ev-man', evManual],
        ['ev-liv2', evLiv2],
      ]),
      livingIds: new Set(['p-liv2']),
      stripLivingPortraits: true,
      compiledMediaOverlay: {
        media: [
          makeMedia('ov-missing', { file: '/media/missing.jpg' }),
          makeMedia('ov-ok', {
            kind: 'family_photo',
            file: '/media/ov-ok.jpg',
            caption: 'Overlay Cap',
            event_id: 'ev-ov',
          }),
        ],
        people: [{ id: 'p-dec2', portrait_url: '/media/ov-portrait.jpg' }],
        events: [{ id: 'ev-ov', photo_url: '/media/ov-ok.jpg' }],
      },
      media: [
        makeMedia('ov-ok', { kind: 'family_photo', file: '/media/ov-ok.jpg' }),
        makeMedia('man-missing', { kind: 'family_photo', file: '/media/missing2.jpg' }),
        makeMedia('man-ok', {
          kind: 'family_photo',
          file: '/media/man-ok.jpg',
          caption: 'Manual Cap',
          event_id: 'ev-man',
          person_id: 'p-dec2',
        }),
      ],
      mediaExists: (url) => !url.includes('missing'),
      resolveThumbUrl: (url) =>
        url?.includes('ov-portrait') || url?.includes('man-ok') ? `${url}?thumb=1` : undefined,
    });

    expect(overlayMedia.some((m) => m.id === 'man-ok' && m.thumb_file === '/media/man-ok.jpg?thumb=1')).toBe(
      true
    );
    expect(dec2.portrait_url).toBe('/media/ov-portrait.jpg');
    expect(dec2.thumb_url).toBe('/media/ov-portrait.jpg?thumb=1');
    expect(liv2.portrait_url).toBeNull();
    expect(evOverlay.photo_url).toBe('/media/ov-ok.jpg');
    expect(evOverlay.photo_placeholder_caption).toBe('Overlay Cap');
    expect(evManual.photo_url).toBe('/media/man-ok.jpg');
  });
});
