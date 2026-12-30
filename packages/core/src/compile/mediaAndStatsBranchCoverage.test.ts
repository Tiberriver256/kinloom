import { describe, expect, it } from 'vitest';
import type { ArchiveEvent, MediaItem, Person, RawPerson } from '../schemas/entities.js';
import { compileAndAttachMedia } from './mediaAndStats.js';

function makeRawPerson(id: string, overrides: Partial<RawPerson> = {}): RawPerson {
  return {
    id,
    slug: id,
    full_name: `Person ${id}`,
    surname: 'Alder',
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

    // Multi-person person_ids (both blocked by living member and allowed for 2 deceased) + empty eventsById fallback scanning sortedEvents
    const decA = {
      ...makeRawPerson('p-decA', { full_name: 'Arthur Alder', slug: 'arthur-alder' }),
      birth_year: 1850,
      death_year: 1920,
      event_count: 0,
      media_count: 0,
      primary_place_id: null,
    } as unknown as Person;
    const decB = {
      ...makeRawPerson('p-decB', { full_name: 'Clara Alder', slug: 'clara-alder' }),
      birth_year: 1852,
      death_year: 1924,
      event_count: 0,
      media_count: 0,
      primary_place_id: null,
    } as unknown as Person;
    const livC = {
      ...makeRawPerson('p-livC', { is_living: true }),
      birth_year: 1995,
      death_year: null,
      event_count: 0,
      media_count: 0,
      primary_place_id: null,
    } as unknown as Person;
    const evScanDec = makeEvent('ev-scan-dec', [{ person_id: 'p-decA' }]);
    const evScanLiv = makeEvent('ev-scan-liv', [{ person_id: 'p-livC' }]);
    const evScanSkip = makeEvent('ev-scan-skip', [{ person_id: 'p-decB' }]);

    const multiMedia = compileAndAttachMedia({
      compiledPeople: [decA, decB, livC],
      sortedEvents: [evScanDec, evScanLiv, evScanSkip],
      peopleById: new Map([
        ['p-decA', decA],
        ['p-decB', decB],
        ['p-livC', livC],
      ]),
      eventsById: new Map(), // Force sortedEvents fallback loop
      livingIds: new Set(['p-livC']),
      stripLivingPortraits: true,
      media: [
        makeMedia('m-group-blocked', { kind: 'family_photo', person_ids: ['p-decA', 'p-livC'] }),
        makeMedia('m-single-pids', { kind: 'portrait', person_ids: ['p-decA'] }),
        makeMedia('m-multi-portrait', { kind: 'portrait', person_ids: ['p-decA', 'p-decB'] }),
        makeMedia('m-ev-scan-dec', { kind: 'family_photo', event_id: 'ev-scan-dec', caption: 'Farm' }),
        makeMedia('m-ev-scan-liv', { kind: 'family_photo', event_id: 'ev-scan-liv', caption: 'Hidden' }),
      ],
    });
    expect(multiMedia.map((m) => m.id)).toEqual([
      'm-single-pids',
      'm-multi-portrait',
      'm-ev-scan-dec',
      'm-ev-scan-liv',
    ]);
    expect(decA.portrait_url).toBe('/media/m-single-pids.jpg');
    expect(decB.portrait_url).toBe('/media/m-multi-portrait.jpg');
    expect(decA.media_count).toBe(2);
    expect(decB.media_count).toBe(1);
    expect(evScanDec.photo_url).toBe('/media/m-ev-scan-dec.jpg');
    expect(evScanDec.photo_placeholder_caption).toBe('Farm');
    expect(evScanLiv.photo_url).toBeNull();

    // Overlay path with undefined arrays, existing portrait/photo, and undefined resolveThumbUrl cleanup
    const decExisting = {
      ...makeRawPerson('p-exist', { portrait_url: '/media/existing-p.jpg' }),
      thumb_url: '/media/stale-thumb.jpg',
      birth_year: 1850,
      death_year: 1920,
      event_count: 0,
      media_count: 0,
      primary_place_id: null,
    } as unknown as Person;
    const decFromMedia = {
      ...makeRawPerson('p-from-media'),
      birth_year: 1855,
      death_year: 1925,
      event_count: 0,
      media_count: 0,
      primary_place_id: null,
    } as unknown as Person;
    const evExistingPhoto = {
      ...makeEvent('ev-exist', [{ person_id: 'p-exist' }]),
      photo_url: '/media/already.jpg',
    };
    const evNoCap = makeEvent('ev-nocap', [{ person_id: 'p-from-media' }]);
    const overlayMinimal = compileAndAttachMedia({
      compiledPeople: [decExisting, decFromMedia],
      sortedEvents: [evExistingPhoto, evNoCap],
      peopleById: new Map([
        ['p-exist', decExisting],
        ['p-from-media', decFromMedia],
      ]),
      eventsById: new Map([
        ['ev-exist', evExistingPhoto],
        ['ev-nocap', evNoCap],
      ]),
      livingIds: new Set(),
      stripLivingPortraits: false,
      compiledMediaOverlay: {},
      media: [
        makeMedia('m-media-portrait', {
          kind: 'portrait',
          person_id: 'p-from-media',
          file: '/media/from-media.jpg',
          caption: '',
        }),
        makeMedia('m-nocap', {
          kind: 'family_photo',
          event_id: 'ev-nocap',
          file: '/media/nocap.jpg',
          caption: '',
        }),
        makeMedia('m-invalid-kind', { kind: 'other' as MediaItem['kind'], file: '/media/skip.jpg' }),
      ],
      resolveThumbUrl: () => undefined,
    });
    expect(overlayMinimal.map((m) => m.id)).toEqual(['m-media-portrait', 'm-nocap']);
    expect(decExisting.thumb_url).toBeUndefined();
    expect(decFromMedia.portrait_url).toBe('/media/from-media.jpg');
    expect(evNoCap.photo_url).toBe('/media/nocap.jpg');
    expect(evNoCap.photo_placeholder_caption).toBeUndefined();
  });
});
