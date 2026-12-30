import { describe, expect, it } from 'vitest';
import type { ArchiveBundle, MediaItem, Person } from '../schemas/entities.js';
import { computeAgeAtMediaDate, validateMediaLifespan } from './mediaAge.js';

function makePerson(overrides: Partial<Person> = {}): Person {
  return {
    id: 'per_sidney',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    alt_names: [],
    sex: 'F',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1898-06-15',
    death_edtf: '1970-03-10',
    portrait_url: null,
    birth_year: 1898,
    death_year: 1970,
    event_count: 2,
    media_count: 1,
    primary_place_id: null,
    ...overrides,
  };
}

function makeMedia(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: 'med_1',
    kind: 'family_photo',
    file: 'media/family-1922.jpg',
    caption: 'Family porch portrait',
    date_edtf: '1922-08-20',
    person_id: 'per_sidney',
    ...overrides,
  };
}

function makeBundle(people: Person[], media?: MediaItem[]): ArchiveBundle {
  return {
    meta: {
      build_mode: 'public',
      generated_at: '2026-01-01T00:00:00.000Z',
      counts: {
        people: people.length,
        living_redacted: people.filter((p) => p.is_living).length,
        events: 0,
        residence_spans: 0,
        places: 0,
        sources: 0,
        media: media?.length ?? 0,
      },
    },
    people,
    events: [],
    residence_spans: [],
    places: [],
    place_ancestors: {},
    kinship: [],
    sources: [],
    media,
  };
}

describe('computeAgeAtMediaDate', () => {
  it('computes exact age across day and month boundaries', () => {
    const person = makePerson({ birth_edtf: '1898-06-15', death_edtf: '1970-03-10' });

    // After birthday (month > birthMonth)
    expect(computeAgeAtMediaDate(person, makeMedia({ date_edtf: '1922-08-20' }))).toEqual({
      age: 24,
      minAge: 24,
      maxAge: 24,
      approximate: false,
      label: 'age 24',
    });

    // Before birthday (month < birthMonth)
    expect(computeAgeAtMediaDate(person, makeMedia({ date_edtf: '1922-03-01' }))).toEqual({
      age: 23,
      minAge: 23,
      maxAge: 23,
      approximate: false,
      label: 'age 23',
    });

    // Same month, day before birthday
    expect(computeAgeAtMediaDate(person, makeMedia({ date_edtf: '1922-06-14' }))).toEqual({
      age: 23,
      minAge: 23,
      maxAge: 23,
      approximate: false,
      label: 'age 23',
    });

    // Same month, exact birthday
    expect(computeAgeAtMediaDate(person, makeMedia({ date_edtf: '1922-06-15' }))).toEqual({
      age: 24,
      minAge: 24,
      maxAge: 24,
      approximate: false,
      label: 'age 24',
    });

    // Same month, month-only media date cannot resolve exact day -> approximate
    expect(computeAgeAtMediaDate(person, makeMedia({ date_edtf: '1922-06' }))).toEqual({
      age: 24,
      minAge: 24,
      maxAge: 24,
      approximate: true,
      label: 'age ~24',
    });
  });

  it('supports year-only, circa ~, decades, ranges, and death clamping', () => {
    const yearOnlyPerson = makePerson({
      birth_edtf: '1898',
      death_edtf: '1923',
      birth_year: 1898,
      death_year: 1923,
    });

    expect(computeAgeAtMediaDate(yearOnlyPerson, makeMedia({ date_edtf: '1922' }))).toEqual({
      age: 24,
      minAge: 24,
      maxAge: 24,
      approximate: true,
      label: 'age ~24',
    });

    expect(computeAgeAtMediaDate(yearOnlyPerson, makeMedia({ date_edtf: '1922~' }))).toEqual({
      age: 24,
      minAge: 24,
      maxAge: 24,
      approximate: true,
      label: 'age ~24',
    });

    // Range 1920/1925 clamped by death year 1923 -> 22..25
    expect(computeAgeAtMediaDate(yearOnlyPerson, makeMedia({ date_edtf: '1920/1925' }))).toEqual({
      minAge: 22,
      maxAge: 25,
      approximate: true,
      label: 'age 22–25',
    });

    // Decade 191X -> 1910..1919 => age 12..21
    expect(computeAgeAtMediaDate(yearOnlyPerson, makeMedia({ date_edtf: '191X' }))).toEqual({
      minAge: 12,
      maxAge: 21,
      approximate: true,
      label: 'age 12–21',
    });

    // Range collapsing to a single year after death clamp (1923/1926, died 1923 -> age ~25)
    expect(computeAgeAtMediaDate(yearOnlyPerson, makeMedia({ date_edtf: '1923/1926' }))).toEqual({
      age: 25,
      minAge: 25,
      maxAge: 25,
      approximate: true,
      label: 'age ~25',
    });

    // Fallback to numeric birth_year when birth_edtf is blank
    const fallbackPerson = makePerson({ birth_edtf: '', birth_year: 1900, death_edtf: '', death_year: null });
    expect(computeAgeAtMediaDate(fallbackPerson, makeMedia({ date_edtf: 'circa 1925' }))).toEqual({
      age: 25,
      minAge: 25,
      maxAge: 25,
      approximate: true,
      label: 'age ~25',
    });
  });

  it('returns null for memorial, gravestone, posthumous, pre-birth, missing/open dates, and living people in public mode', () => {
    const person = makePerson({ birth_edtf: '1898-06-15', death_edtf: '1970-03-10' });

    // Memorial & gravestone kinds/captions/extensions
    expect(computeAgeAtMediaDate(person, makeMedia({ kind: 'headstone', date_edtf: '1971' }))).toBeNull();
    expect(
      computeAgeAtMediaDate(
        person,
        makeMedia({ caption: 'Gravestone at Oak Hill Cemetery', date_edtf: '1922' })
      )
    ).toBeNull();
    expect(
      computeAgeAtMediaDate(person, makeMedia({ extensions: { memorial: true }, date_edtf: '1922' }))
    ).toBeNull();

    // Posthumous (year, month, day after death)
    expect(computeAgeAtMediaDate(person, makeMedia({ date_edtf: '1971-01-01' }))).toBeNull();
    expect(computeAgeAtMediaDate(person, makeMedia({ date_edtf: '1970-05-01' }))).toBeNull();
    expect(computeAgeAtMediaDate(person, makeMedia({ date_edtf: '1970-03-12' }))).toBeNull();

    // Pre-birth
    expect(computeAgeAtMediaDate(person, makeMedia({ date_edtf: '1897-01-01' }))).toBeNull();
    expect(computeAgeAtMediaDate(person, makeMedia({ date_edtf: '1898-04-01' }))).toBeNull();
    expect(computeAgeAtMediaDate(person, makeMedia({ date_edtf: '1898-06-10' }))).toBeNull();
    expect(computeAgeAtMediaDate(person, makeMedia({ date_edtf: '1890/1895' }))).toBeNull();

    // Missing or open/invalid dates
    expect(computeAgeAtMediaDate(person, makeMedia({ date_edtf: '' }))).toBeNull();
    expect(computeAgeAtMediaDate(person, makeMedia({ date_edtf: '1920/' }))).toBeNull();
    expect(computeAgeAtMediaDate(person, makeMedia({ date_edtf: '/1920' }))).toBeNull();
    expect(computeAgeAtMediaDate(person, makeMedia({ date_edtf: '../..' }))).toBeNull();
    expect(computeAgeAtMediaDate(person, makeMedia({ date_edtf: '1925/1920' }))).toBeNull();
    expect(computeAgeAtMediaDate(person, makeMedia({ date_edtf: 'undated' }))).toBeNull();

    // Living people in public mode or redacted placeholder return null; private mode still computes
    const livingPrivate = makePerson({
      full_name: 'Alex Garcia',
      is_living: true,
      birth_edtf: '1990-05-01',
      birth_year: 1990,
      death_edtf: '',
      death_year: null,
    });
    expect(
      computeAgeAtMediaDate(livingPrivate, makeMedia({ date_edtf: '2020-06-01' }), { buildMode: 'public' })
    ).toBeNull();
    expect(
      computeAgeAtMediaDate(livingPrivate, makeMedia({ date_edtf: '2020-06-01' }), { buildMode: 'private' })
    ).toEqual({
      age: 30,
      minAge: 30,
      maxAge: 30,
      approximate: false,
      label: 'age 30',
    });

    const livingRedacted = makePerson({
      full_name: 'Living',
      is_living: true,
      birth_edtf: '',
      birth_year: null,
      death_edtf: '',
      death_year: null,
    });
    expect(computeAgeAtMediaDate(livingRedacted, makeMedia({ date_edtf: '2020' }))).toBeNull();
  });
});

describe('validateMediaLifespan', () => {
  it('flags born-after-media and died->1-year-before-media on non-memorial media while excluding documents and memorials', () => {
    const sidney = makePerson({
      id: 'per_sidney',
      full_name: 'Sidney Jones',
      birth_edtf: '1898',
      death_edtf: '1940',
      birth_year: 1898,
      death_year: 1940,
    });
    const alex = makePerson({
      id: 'per_alex',
      full_name: 'Alex Garcia',
      birth_edtf: '1925',
      death_edtf: '1990',
      birth_year: 1925,
      death_year: 1990,
    });
    const redactedLiving = makePerson({
      id: 'per_living',
      full_name: 'Living',
      is_living: true,
      birth_edtf: '',
      death_edtf: '',
      birth_year: null,
      death_year: null,
    });

    const media: MediaItem[] = [
      // Valid photo within both lifespans
      makeMedia({
        id: 'med_ok',
        kind: 'family_photo',
        date_edtf: '1930',
        person_ids: ['per_sidney', 'per_alex'],
      }),
      // Photo within 1 year after death (1941 vs death 1940) -> allowed
      makeMedia({
        id: 'med_death_plus_one',
        kind: 'portrait',
        date_edtf: '1941',
        person_id: 'per_sidney',
      }),
      // Alex born 1925, photo dated 1920 -> born_after_media (5 years)
      makeMedia({
        id: 'med_born_after',
        kind: 'family_photo',
        date_edtf: '1920',
        person_ids: ['per_alex', 'per_living'],
      }),
      // Sidney died 1940, photo dated 1945 -> died_before_media (5 years)
      makeMedia({
        id: 'med_died_before',
        kind: 'portrait',
        date_edtf: '1945',
        person_id: 'per_sidney',
      }),
      // Open-right interval 1950/ -> Sidney died 1940 (10 years before)
      makeMedia({
        id: 'med_open_right',
        kind: 'milestone',
        date_edtf: '1950/',
        person_id: 'per_sidney',
      }),
      // Open-left interval /1924 -> Alex born 1925 (1 year after)
      makeMedia({
        id: 'med_open_left',
        kind: 'video_story',
        date_edtf: '/1924',
        person_id: 'per_alex',
      }),
      // Excluded kinds: headstone, document_scan, record_scan, memorial extension, obituary caption
      makeMedia({
        id: 'med_headstone',
        kind: 'headstone',
        date_edtf: '1999',
        person_id: 'per_sidney',
      }),
      makeMedia({
        id: 'med_doc',
        kind: 'document_scan',
        date_edtf: '1999',
        person_id: 'per_sidney',
      }),
      makeMedia({
        id: 'med_record',
        kind: 'record_scan',
        date_edtf: '1999',
        person_id: 'per_sidney',
      }),
      makeMedia({
        id: 'med_memorial_ext',
        kind: 'portrait',
        date_edtf: '1999',
        person_id: 'per_sidney',
        extensions: { posthumous: true },
      }),
      makeMedia({
        id: 'med_obituary_caption',
        kind: 'family_photo',
        caption: 'Newspaper obituary clipping',
        date_edtf: '1999',
        person_id: 'per_sidney',
      }),
      // Undated or unparseable media is skipped cleanly
      makeMedia({
        id: 'med_undated',
        kind: 'portrait',
        date_edtf: '',
        person_id: 'per_sidney',
      }),
      makeMedia({
        id: 'med_invalid_date',
        kind: 'portrait',
        date_edtf: 'bad/date',
        person_id: 'per_sidney',
      }),
    ];

    const findings = validateMediaLifespan(makeBundle([sidney, alex, redactedLiving], media));

    expect(findings).toEqual([
      {
        mediaId: 'med_born_after',
        mediaFile: 'media/family-1922.jpg',
        mediaKind: 'family_photo',
        mediaDateEdtf: '1920',
        mediaYearRange: [1920, 1920],
        personId: 'per_alex',
        personName: 'Alex Garcia',
        issue: 'born_after_media',
        personBirthYear: 1925,
        personDeathYear: 1990,
        yearDelta: 5,
        message: 'Alex Garcia was born in 1925, 5 years after media date 1920.',
      },
      {
        mediaId: 'med_died_before',
        mediaFile: 'media/family-1922.jpg',
        mediaKind: 'portrait',
        mediaDateEdtf: '1945',
        mediaYearRange: [1945, 1945],
        personId: 'per_sidney',
        personName: 'Sidney Jones',
        issue: 'died_before_media',
        personBirthYear: 1898,
        personDeathYear: 1940,
        yearDelta: 5,
        message: 'Sidney Jones died in 1940, 5 years before non-memorial media date 1945.',
      },
      {
        mediaId: 'med_open_left',
        mediaFile: 'media/family-1922.jpg',
        mediaKind: 'video_story',
        mediaDateEdtf: '/1924',
        mediaYearRange: [null, 1924],
        personId: 'per_alex',
        personName: 'Alex Garcia',
        issue: 'born_after_media',
        personBirthYear: 1925,
        personDeathYear: 1990,
        yearDelta: 1,
        message: 'Alex Garcia was born in 1925, 1 year after media date /1924.',
      },
      {
        mediaId: 'med_open_right',
        mediaFile: 'media/family-1922.jpg',
        mediaKind: 'milestone',
        mediaDateEdtf: '1950/',
        mediaYearRange: [1950, null],
        personId: 'per_sidney',
        personName: 'Sidney Jones',
        issue: 'died_before_media',
        personBirthYear: 1898,
        personDeathYear: 1940,
        yearDelta: 10,
        message: 'Sidney Jones died in 1940, 10 years before non-memorial media date 1950/.',
      },
    ]);

    // Empty media array returns empty findings
    expect(validateMediaLifespan(makeBundle([sidney], undefined))).toEqual([]);
  });
});
