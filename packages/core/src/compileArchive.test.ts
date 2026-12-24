import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { compileArchive, compileArchiveDual } from './compileArchive.js';
import { computeLifeOverlap } from './domain/kinshipFinder.js';
import { isPersonAliveInYear } from './domain/timeSnapshot.js';
import { patchCompiledBundle } from './patchArchive.js';
import {
  applyPrivacyFilter,
  assertMediaAllowedForPrivacy,
  filterSourcesForPrivacy,
  isPersonLivingPublic,
  PrivacyViolationError,
  redactSingleEvent,
  redactSinglePerson,
  redactSingleSource,
  resolveEffectiveLiving,
  sanitizeEventForWrite,
  sanitizePersonForWrite,
} from './privacy.js';
import { parseKinloomConfig } from './schemas/config.js';
import type {
  KinshipEdge,
  MediaItem,
  Narrative,
  Place,
  RawEvent,
  RawPerson,
  SourceRecord,
} from './schemas/entities.js';

const SYNTHETIC_CONFIG = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_FAMILY_ARCHIVE',
  },
  defaultBranchId: 'alder_main',
  branches: [
    {
      id: 'alder_main',
      label: 'Alder Lineage',
      surnames: ['Alder'],
      lineageGroups: ['ancestor', 'descendant'],
    },
    { id: 'mercer_side', label: 'Mercer Branch', surnames: ['Mercer'] },
  ],
  migrationEras: [
    { id: 'europe', label: 'Europe', minLng: -20 },
    { id: 'midwest', label: 'Midwest', maxLng: -20 },
  ],
});

const SYNTHETIC_PLACES: Place[] = [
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
    id: 'plc_riverdale',
    slug: 'riverdale-ohio-usa',
    name: 'Riverdale',
    full_name: 'Riverdale, Ohio, USA',
    place_type: 'town',
    parent_id: 'plc_ohio',
    lat: 40.1,
    lng: -83.1,
  },
];

const SYNTHETIC_PEOPLE: RawPerson[] = [
  {
    id: 'per_arthur_alder',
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
    id: 'per_clara_mercer',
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
    id: 'per_elena_alder',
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
    portrait_url: '/media/photos/elena-private.jpg',
  },
];

const SYNTHETIC_EVENTS: RawEvent[] = [
  {
    id: 'evt_1880_resi',
    title: 'Arthur Alder resided in Riverdale',
    scope: 'personal',
    event_kind: 'residence_anchor',
    category: 'homestead',
    edtf_date: '1880',
    place_id: 'plc_riverdale',
    summary: 'Arthur Alder enumerated in 1880 census (GEDCOM @I1@).',
    severity_rank: 4,
    participants: [{ person_id: 'per_arthur_alder', role: 'resident' }],
    sources: [
      { source_id: 'src_census_1880', confidence: 'high', citation_detail: 'Number: 123-45-6789; Roll 42' },
    ],
  },
  {
    id: 'evt_1890_resi',
    title: 'Arthur Alder resided in Riverdale',
    scope: 'personal',
    event_kind: 'residence_anchor',
    category: 'homestead',
    edtf_date: '1890',
    place_id: 'plc_riverdale',
    summary: 'Arthur Alder enumerated in 1890 directory.',
    severity_rank: 4,
    participants: [{ person_id: 'per_arthur_alder', role: 'resident' }],
    sources: [{ source_id: 'src_census_1880', confidence: 'high' }],
  },
  {
    id: 'evt_1984_living_birth',
    title: 'Birth of Elena Alder',
    scope: 'personal',
    event_kind: 'point_event',
    category: 'life_milestone',
    edtf_date: '1984-06-21',
    place_id: 'plc_riverdale',
    summary: 'Elena Alder was born at Riverdale Hospital.',
    severity_rank: 5,
    participants: [{ person_id: 'per_elena_alder', role: 'birth_subject' }],
    sources: [],
  },
  {
    id: 'evt_1990_shared',
    title: 'Family reunion with Elena Alder and Arthur Alder memorial',
    scope: 'family',
    event_kind: 'point_event',
    category: 'family_milestone',
    edtf_date: '1990-07-04',
    place_id: 'plc_riverdale',
    summary: 'Elena Alder attended the memorial gathering in Riverdale.',
    severity_rank: 5,
    participants: [
      { person_id: 'per_arthur_alder', role: 'memorial' },
      { person_id: 'per_elena_alder', role: 'attendee' },
    ],
    sources: [],
  },
];

const SYNTHETIC_SOURCES: SourceRecord[] = [
  {
    id: 'src_census_1880',
    citation: '1880 United States Federal Census (Ancestry GEDCOM @S1@)',
    source_type: 'census',
    repository: 'National Archives and Records Administration (NARA)',
  },
];

const SYNTHETIC_KINSHIP: KinshipEdge[] = [
  { from: 'per_arthur_alder', to: 'per_clara_mercer', relation: 'spouse', family_xref: '@F1@' },
  { from: 'per_clara_mercer', to: 'per_arthur_alder', relation: 'spouse', family_xref: '@F1@' },
];

const SYNTHETIC_MEDIA: MediaItem[] = [
  {
    id: 'med_joint_stone',
    kind: 'headstone',
    person_ids: ['per_arthur_alder', 'per_clara_mercer'],
    file: '/media/photos/alder-mercer-stone.jpg',
    caption: 'Arthur Alder and Clara Mercer joint headstone',
  },
  {
    id: 'med_living_photo',
    kind: 'family_photo',
    person_ids: ['per_arthur_alder', 'per_elena_alder'],
    file: '/media/photos/living-group.jpg',
    caption: 'Group photo containing living relative',
  },
];

describe('compileArchive and living-person privacy', () => {
  it('compiles public bundle with full living redaction, shared multi-person media, and cleaned citations', () => {
    const result = compileArchive({
      people: SYNTHETIC_PEOPLE,
      events: SYNTHETIC_EVENTS,
      places: SYNTHETIC_PLACES,
      sources: SYNTHETIC_SOURCES,
      kinship: SYNTHETIC_KINSHIP,
      media: SYNTHETIC_MEDIA,
      siteConfig: SYNTHETIC_CONFIG,
      mode: 'public',
      generatedAt: '2026-11-24T00:00:00.000Z',
    });

    const { bundle } = result;
    const expectedLivingCount = SYNTHETIC_PEOPLE.filter((p) => p.is_living).length;
    expect(bundle.meta.build_mode).toBe('public');
    expect(bundle.meta.counts.people).toBe(SYNTHETIC_PEOPLE.length);
    expect(bundle.meta.counts.living_redacted).toBe(expectedLivingCount);
    expect(bundle.residence_spans.map((span) => span.person_id)).toEqual(['per_arthur_alder']);
    expect(bundle.meta.counts.residence_spans).toBe(bundle.residence_spans.length);

    // Living person completely redacted in public mode
    const elena = bundle.people.find((p) => p.id === 'per_elena_alder');
    expect(elena?.full_name).toBe('Living');
    expect(elena?.birth_edtf).toBe('');
    expect(elena?.birth_year).toBeNull();
    expect(elena?.portrait_url).toBeNull();
    expect(elena?.media_count).toBe(0);

    // Living-only event dropped; shared event scrubbed
    expect(bundle.events.find((e) => e.id === 'evt_1984_living_birth')).toBeUndefined();
    const shared = bundle.events.find((e) => e.id === 'evt_1990_shared');
    expect(shared?.title).toBe('Family reunion with Living and Arthur Alder memorial');
    expect(shared?.place_id).toBeNull();
    expect(shared?.summary).toBe('Shared family milestone (details redacted for living participants).');

    // Citation SSN redacted and GEDCOM suffix stripped
    const resi = bundle.events.find((e) => e.id === 'evt_1880_resi');
    expect(resi?.summary).toBe('Arthur Alder enumerated in 1880 census.');
    expect(resi?.sources[0]?.citation_detail).toBe('Roll 42');
    expect(bundle.sources[0]?.citation).toBe('1880 United States Federal Census');

    // Config-driven branch assignment (no hardcoded family names)
    const arthur = bundle.people.find((p) => p.id === 'per_arthur_alder');
    const clara = bundle.people.find((p) => p.id === 'per_clara_mercer');
    expect(arthur?.branch).toBe('alder_main');
    expect(clara?.branch).toBe('mercer_side');

    // Multi-person headstone increments media_count for BOTH deceased people; photo with living person excluded
    expect(bundle.media?.map((item) => item.id)).toEqual(['med_joint_stone']);
    expect(arthur?.media_count).toBe(1);
    expect(clara?.media_count).toBe(1);
  });

  it('compiles private bundle keeping living name and birth year only, stripping exact birthdate, place, and portrait', () => {
    const result = compileArchive({
      people: SYNTHETIC_PEOPLE,
      events: SYNTHETIC_EVENTS,
      places: SYNTHETIC_PLACES,
      sources: SYNTHETIC_SOURCES,
      kinship: SYNTHETIC_KINSHIP,
      media: SYNTHETIC_MEDIA,
      siteConfig: SYNTHETIC_CONFIG,
      mode: 'private',
      generatedAt: '2026-11-24T00:00:00.000Z',
    });

    const elena = result.bundle.people.find((p) => p.id === 'per_elena_alder');
    expect(elena?.full_name).toBe('Elena Alder');
    expect(elena?.birth_edtf).toBe('1984');
    expect(elena?.birth_year).toBe(1984);
    expect(elena?.portrait_url).toBeNull();
    expect(elena?.media_count).toBe(0);

    const birthEv = result.bundle.events.find((e) => e.id === 'evt_1984_living_birth');
    expect(birthEv?.edtf_date).toBe('1984');
    expect(birthEv?.place_id).toBeNull();
    expect(birthEv?.summary).toBe('Living relative record (location and exact date omitted).');
  });

  it('maintains exact compileArchiveDual parity with separate private and public compileArchive calls across shared and mixed-living residence anchors', () => {
    const narratives: Narrative[] = [
      {
        id: 'nar_arthur_bio',
        slug: 'arthur-alder-bio',
        kind: 'biography',
        title: 'Life of Arthur Alder',
        body_md: 'Arthur Alder settled in Riverdale; later recalled by Elena Alder.',
        person_ids: ['per_arthur_alder'],
        place_ids: ['plc_riverdale'],
        event_ids: ['evt_1880_resi'],
        source_ids: ['src_census_1880'],
      },
    ];
    const mixedAnchorEvent: RawEvent = {
      id: 'evt_1915_mixed_resi',
      title: 'Shared Riverdale household',
      scope: 'family',
      event_kind: 'residence_anchor',
      category: 'homestead',
      edtf_date: '1915',
      place_id: 'plc_ohio',
      summary: 'Mixed deceased and living household anchor.',
      severity_rank: 4,
      participants: [
        { person_id: 'per_arthur_alder', role: 'head' },
        { person_id: 'per_elena_alder', role: 'relative' },
      ],
      sources: [{ source_id: 'src_census_1880', confidence: 'high' }],
    };

    const scenarios = [
      { events: SYNTHETIC_EVENTS, siteConfig: SYNTHETIC_CONFIG },
      { events: [...SYNTHETIC_EVENTS, mixedAnchorEvent], siteConfig: SYNTHETIC_CONFIG },
      {
        events: [...SYNTHETIC_EVENTS, mixedAnchorEvent],
        siteConfig: parseKinloomConfig({
          ...SYNTHETIC_CONFIG,
          privacy: { ...SYNTHETIC_CONFIG.privacy, stripLivingResidenceSpans: false },
        }),
      },
    ];

    for (const scenario of scenarios) {
      const base = {
        people: SYNTHETIC_PEOPLE,
        events: scenario.events,
        places: SYNTHETIC_PLACES,
        sources: SYNTHETIC_SOURCES,
        kinship: SYNTHETIC_KINSHIP,
        media: SYNTHETIC_MEDIA,
        narratives,
        siteConfig: scenario.siteConfig,
        generatedAt: '2026-11-24T00:00:00.000Z',
        version: '1.2.0',
      };
      const dual = compileArchiveDual(base);
      const priv = compileArchive({ ...base, mode: 'private' });
      const pub = compileArchive({ ...base, mode: 'public' });

      expect(dual.privateResult).toEqual(priv);
      expect(dual.publicResult).toEqual(pub);
    }
  });

  it('enforces single-entity API boundary redaction and write sanitization', () => {
    const living = SYNTHETIC_PEOPLE[2];
    const sanitized = sanitizePersonForWrite(living!);
    expect(sanitized.full_name).toBe('Elena Alder');
    expect(sanitized.birth_edtf).toBe('1984');
    expect(sanitized.portrait_url).toBeNull();

    const pub = redactSinglePerson(living!, 'public');
    expect(pub.full_name).toBe('Living');
    expect(pub.birth_edtf).toBe('');
    expect(pub.portrait_url).toBeNull();

    expect(
      isPersonLivingPublic({
        hasDeathOrBurial: false,
        birthYear: 1925,
        earliestEventYear: 1925,
        referenceYear: 2026,
      })
    ).toBe(false);
    expect(
      isPersonLivingPublic({
        hasDeathOrBurial: false,
        birthYear: 1926,
        earliestEventYear: 1926,
        referenceYear: 2026,
      })
    ).toBe(true);

    // Single-entity event write sanitizer
    const livingIds = new Set(['per_elena_alder']);
    const sanitizedEvent = sanitizeEventForWrite(SYNTHETIC_EVENTS[2]!, livingIds);
    expect(sanitizedEvent.edtf_date).toBe('1984');
    expect(sanitizedEvent.place_id).toBeNull();
    expect(sanitizedEvent.summary).toBe('Living relative record (location and exact date omitted).');

    const sanitizedNoYear = sanitizeEventForWrite(SYNTHETIC_EVENTS[2]!, livingIds, {
      privateModeShowsBirthYear: false,
      privateModeShowsBirthDate: false,
    });
    expect(sanitizedNoYear.edtf_date).toBe('');

    // Single-entity media privacy assertion (direct person_ids and via event participants)
    expect(() => assertMediaAllowedForPrivacy(SYNTHETIC_MEDIA[1]!, livingIds)).toThrow(PrivacyViolationError);
    const eventsById = new Map(SYNTHETIC_EVENTS.map((e) => [e.id, e]));
    expect(() =>
      assertMediaAllowedForPrivacy(
        { id: 'med_ev_living', event_id: 'evt_1990_shared' },
        livingIds,
        eventsById
      )
    ).toThrow(PrivacyViolationError);
    expect(() => assertMediaAllowedForPrivacy(SYNTHETIC_MEDIA[0]!, livingIds, eventsById)).not.toThrow();
  });

  it('wires siteConfig.privacy cutoff, referenceYear, and config schemaVersion + wiki defaults', () => {
    expect(SYNTHETIC_CONFIG.schemaVersion).toBe(1);
    expect(SYNTHETIC_CONFIG.wiki).toBeUndefined();

    const customCfg = parseKinloomConfig({
      site: {
        title: 'Custom Privacy Archive',
        familyName: 'Alder',
        gedcomSourceName: 'CUSTOM_ARCHIVE',
      },
      privacy: {
        livingCutoffYears: 80,
        referenceYear: 2020,
        privateModeShowsBirthYear: false,
        privateModeShowsBirthDate: false,
        stripLivingPortraits: true,
        stripLivingResidenceSpans: true,
      },
      wiki: {
        allowTalk: true,
        allowWatchlists: true,
        maxUploadBytes: 10_000_000,
      },
    });
    expect(customCfg.schemaVersion).toBe(1);
    expect(customCfg.wiki?.allowWatchlists).toBe(true);

    // Born 1945 with no death date and is_living=false -> > (2020 - 80 = 1940), auto-protected as living
    const recentUnflagged: RawPerson = {
      id: 'per_recent',
      slug: 'recent-alder',
      full_name: 'Sam Alder',
      given_name: 'Sam',
      surname: 'Alder',
      alt_names: [],
      sex: 'U',
      is_living: false,
      lineage_group: 'descendant',
      birth_edtf: '1945-02-10',
      death_edtf: '',
      portrait_url: '/media/sam.jpg',
    };
    const { bundle } = compileArchive({
      people: [recentUnflagged],
      events: [],
      places: [],
      sources: [],
      kinship: [],
      siteConfig: customCfg,
      mode: 'private',
      generatedAt: '2026-11-24T00:00:00.000Z',
    });
    expect(bundle.people[0]?.is_living).toBe(true);
    expect(bundle.people[0]?.birth_edtf).toBe('');
    expect(bundle.people[0]?.birth_year).toBeNull();
    expect(bundle.people[0]?.portrait_url).toBeNull();
  });

  it('flags living person names mentioned in non-living public events via precompiled livingPattern', () => {
    const leakEvent: RawEvent = {
      id: 'evt_leak_check',
      title: 'Arthur Alder reunion noted by Elena Alder',
      scope: 'family',
      event_kind: 'point_event',
      edtf_date: '1910',
      place_id: 'plc_riverdale',
      summary: 'Later transcribed by Elena Alder in a family notebook.',
      participants: [{ person_id: 'per_arthur_alder', role: 'subject' }],
      sources: [],
    };
    const result = compileArchive({
      people: SYNTHETIC_PEOPLE,
      events: [...SYNTHETIC_EVENTS, leakEvent],
      places: SYNTHETIC_PLACES,
      sources: SYNTHETIC_SOURCES,
      kinship: SYNTHETIC_KINSHIP,
      siteConfig: SYNTHETIC_CONFIG,
      mode: 'public',
      generatedAt: '2026-11-24T00:00:00.000Z',
    });
    expect(result.reviewFlags).toEqual([
      "[evt_leak_check] 'Arthur Alder reunion noted by Elena Alder' mentions living person 'Elena Alder' in event title.",
      "[evt_leak_check] 'Arthur Alder reunion noted by Elena Alder' mentions living person 'Elena Alder' in summary prose.",
    ]);
  });

  it('property: living exact birthdates and portraits never survive private or public privacy filter', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1930, max: 2025 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 28 }),
        fc.constantFrom<'public' | 'private'>('public', 'private'),
        (year, month, day, mode) => {
          const exactDate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const person: RawPerson = {
            id: 'per_test_living',
            slug: 'test-living',
            full_name: 'Morgan Mercer',
            given_name: 'Morgan',
            surname: 'Mercer',
            alt_names: [],
            sex: 'U',
            is_living: true,
            lineage_group: 'descendant',
            birth_edtf: exactDate,
            death_edtf: '',
            portrait_url: '/media/photos/secret.jpg',
          };
          const { people } = applyPrivacyFilter([person], [], [], mode);
          expect(people[0]?.portrait_url).toBeNull();
          expect(people[0]?.birth_edtf).not.toContain('-');
          if (mode === 'public') {
            expect(people[0]?.full_name).toBe('Living');
            expect(people[0]?.birth_edtf).toBe('');
          } else {
            expect(people[0]?.full_name).toBe('Morgan Mercer');
            expect(people[0]?.birth_edtf).toBe(String(year));
          }
        }
      ),
      { numRuns: 60 }
    );
  });

  it('evaluates birth-year living cutoffs deterministically from explicit referenceYear and Clock boundaries', () => {
    const person1926 = {
      is_living: false,
      birth_edtf: '1926-03-14',
      death_edtf: '',
    };

    expect(
      isPersonLivingPublic({
        hasDeathOrBurial: false,
        birthYear: 1926,
        earliestEventYear: 1926,
        referenceYear: 2026,
      })
    ).toBe(true);
    expect(resolveEffectiveLiving(person1926, undefined, 2026)).toBe(true);

    expect(
      isPersonLivingPublic({
        hasDeathOrBurial: false,
        birthYear: 1926,
        earliestEventYear: 1926,
        referenceYear: 2027,
      })
    ).toBe(false);
    expect(resolveEffectiveLiving(person1926, undefined, 2027)).toBe(false);

    expect(() => resolveEffectiveLiving(person1926)).toThrow(RangeError);

    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2030-05-01T00:00:00.000Z'));
      const livingPerson = {
        id: 'p_living_clock',
        slug: 'living-clock',
        full_name: 'Jordan Alder',
        given_name: 'Jordan',
        surname: 'Alder',
        alt_names: [],
        sex: 'U' as const,
        is_living: true,
        lineage_group: 'core',
        birth_edtf: '1990',
        death_edtf: '',
        portrait_url: null,
        birth_year: 1990,
        death_year: null,
        thumb_url: null,
        media_count: 0,
        event_count: 0,
        primary_place_id: null,
      };
      expect(isPersonAliveInYear(livingPerson, 2029)).toBe(true);
      expect(computeLifeOverlap(livingPerson, livingPerson)?.end).toBe(2030);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('compileArchive media attachment, overlay merging, thumbnail resolution, and living-event photo guards', () => {
  it('attaches portrait and milestone media across fast-path and compiledMediaOverlay pipelines while stripping living participant event photos', () => {
    const mediaList = [
      ...SYNTHETIC_MEDIA,
      {
        id: 'med_joint_stone', // duplicate ID ignored
        kind: 'headstone' as const,
        person_ids: ['per_arthur_alder'],
        file: '/media/dup.jpg',
        caption: 'Duplicate',
      },
      {
        id: 'med_arthur_portrait',
        kind: 'portrait' as const,
        person_id: 'per_arthur_alder',
        file: '/media/arthur-portrait.jpg',
        caption: 'Arthur portrait',
      },
      {
        id: 'med_resi_hero',
        kind: 'milestone' as const,
        event_id: 'evt_1880_resi',
        file: '/media/homestead-1880.jpg',
        caption: 'Alder homestead in 1880',
      },
      {
        id: 'med_shared_living_event',
        kind: 'milestone' as const,
        event_id: 'evt_1990_shared',
        file: '/media/reunion-1990.jpg',
        caption: 'Reunion with living participant',
      },
      {
        id: 'med_missing_disk',
        kind: 'family_photo' as const,
        person_id: 'per_clara_mercer',
        file: '/media/missing.jpg',
        caption: 'Missing file',
      },
    ];

    const eventsWithExistingPhoto: RawEvent[] = [
      ...SYNTHETIC_EVENTS,
      {
        id: 'evt_1905_preset_photo',
        title: 'Preset Event Photo',
        scope: 'family',
        event_kind: 'point_event',
        edtf_date: '1905',
        place_id: 'plc_riverdale',
        summary: 'Already has photo_url.',
        photo_url: '/media/existing-event.jpg',
        participants: [{ person_id: 'per_arthur_alder', role: 'subject' }],
        sources: [],
      },
    ];

    // 1. Fast path (no compiledMediaOverlay / mediaExists / resolveThumbUrl)
    const fastDual = compileArchiveDual({
      people: SYNTHETIC_PEOPLE,
      events: eventsWithExistingPhoto,
      places: SYNTHETIC_PLACES,
      sources: SYNTHETIC_SOURCES,
      kinship: SYNTHETIC_KINSHIP,
      media: mediaList,
      siteConfig: SYNTHETIC_CONFIG,
      generatedAt: '2026-11-24T00:00:00.000Z',
    });
    const fastArthur = fastDual.publicResult.bundle.people.find((p) => p.id === 'per_arthur_alder');
    expect(fastArthur?.portrait_url).toBe('/media/arthur-portrait.jpg');
    const fastResi = fastDual.publicResult.bundle.events.find((e) => e.id === 'evt_1880_resi');
    expect(fastResi?.photo_url).toBe('/media/homestead-1880.jpg');
    expect(fastResi?.photo_placeholder_caption).toBe('Alder homestead in 1880');
    const fastShared = fastDual.publicResult.bundle.events.find((e) => e.id === 'evt_1990_shared');
    expect(fastShared?.photo_url).toBeUndefined();

    // 2. Overlay + mediaExists + resolveThumbUrl path
    const withOverlay = compileArchive({
      people: SYNTHETIC_PEOPLE,
      events: eventsWithExistingPhoto,
      places: SYNTHETIC_PLACES,
      sources: SYNTHETIC_SOURCES,
      kinship: SYNTHETIC_KINSHIP,
      media: mediaList,
      compiledMediaOverlay: {
        media: [
          {
            id: 'med_overlay_keep',
            kind: 'document_scan',
            person_id: 'per_clara_mercer',
            file: '/media/clara-deed.jpg',
            caption: 'Clara deed scan',
          },
          {
            id: 'med_overlay_missing',
            kind: 'document_scan',
            person_id: 'per_clara_mercer',
            file: '/media/overlay-missing.jpg',
            caption: 'Missing overlay',
          },
        ],
        people: [{ id: 'per_clara_mercer', portrait_url: '/media/clara-overlay-portrait.jpg' }],
        events: [{ id: 'evt_1890_resi', photo_url: '/media/clara-deed.jpg' }],
      },
      mediaExists: (filePath) => !filePath.includes('missing'),
      resolveThumbUrl: (url) => (url?.includes('clara') ? `${url}.thumb.webp` : undefined),
      siteConfig: SYNTHETIC_CONFIG,
      mode: 'public',
      generatedAt: '2026-11-24T00:00:00.000Z',
    });

    const overlayClara = withOverlay.bundle.people.find((p) => p.id === 'per_clara_mercer');
    expect(overlayClara?.portrait_url).toBe('/media/clara-overlay-portrait.jpg');
    expect(overlayClara?.thumb_url).toBe('/media/clara-overlay-portrait.jpg.thumb.webp');
    const overlayArthur = withOverlay.bundle.people.find((p) => p.id === 'per_arthur_alder');
    expect(overlayArthur?.portrait_url).toBe('/media/arthur-portrait.jpg');
    expect(overlayArthur?.thumb_url).toBeUndefined();
    const overlayDeathEv = withOverlay.bundle.events.find((e) => e.id === 'evt_1890_resi');
    expect(overlayDeathEv?.photo_url).toBe('/media/clara-deed.jpg');
    expect(overlayDeathEv?.photo_placeholder_caption).toBe('Clara deed scan');
  });

  it('scrubs living event citation_detail/claimed_date/scan fields and scrubs living full names from public sources without altering historical citations', () => {
    const people: RawPerson[] = [
      ...SYNTHETIC_PEOPLE,
      {
        id: 'per_elena_middle',
        slug: 'alice-marie-smith',
        full_name: 'Alice Marie Smith',
        given_name: 'Alice Marie',
        surname: 'Smith',
        alt_names: ['Alice Jones'],
        sex: 'F',
        is_living: true,
        lineage_group: 'descendant',
        birth_edtf: '1991-09-12',
        death_edtf: '',
        portrait_url: null,
      },
      {
        id: 'per_living_homonym',
        slug: 'arthur-james-alder',
        full_name: 'Arthur James Alder',
        given_name: 'Arthur James',
        surname: 'Alder',
        alt_names: [],
        sex: 'M',
        is_living: true,
        lineage_group: 'descendant',
        birth_edtf: '1988-03-04',
        death_edtf: '',
        portrait_url: null,
      },
    ];

    const events: RawEvent[] = [
      ...SYNTHETIC_EVENTS,
      {
        id: 'evt_1985_mixed_marriage',
        title: 'Marriage of Arthur Alder and Elena Alder',
        scope: 'family',
        event_kind: 'point_event',
        edtf_date: '1985-06-14',
        place_id: 'plc_riverdale',
        summary: 'Married on June 14, 1985 at 123 Oak St, Riverdale.',
        photo_url: '/media/private-wedding.jpg',
        photo_placeholder_caption: 'Wedding portrait in Riverdale',
        participants: [
          { person_id: 'per_arthur_alder', role: 'witness' },
          { person_id: 'per_elena_alder', role: 'spouse' },
        ],
        sources: [
          {
            source_id: 'src_census_1880',
            confidence: 'high',
            claimed_date: '1985-06-14',
            citation_detail: 'License #4421, 1985-06-14, 123 Oak St, Riverdale, OH',
            scan_url: '/media/scans/license-4421.jpg',
            scan_title: 'Marriage certificate for Elena Alder (1985-06-14)',
          },
        ],
      },
      {
        id: 'evt_1875_deceased_citing_living',
        title: 'Arthur Alder Family Bible',
        scope: 'personal',
        event_kind: 'point_event',
        edtf_date: '1875-03-01',
        place_id: 'plc_riverdale',
        summary: 'Recorded in the Alder family bible.',
        participants: [{ person_id: 'per_arthur_alder', role: 'subject' }],
        sources: [
          {
            source_id: 'src_oral_history',
            confidence: 'medium',
            citation_detail: 'Photocopied from bible kept by Alice Smith and Elena Alder',
            scan_title: 'Scan contributed by Alice Marie Smith',
          },
        ],
      },
    ];

    const sources: SourceRecord[] = [
      {
        id: 'src_census_1880',
        citation: '1880 United States Federal Census, Alder County, Ohio — Arthur Alder household',
        source_type: 'census',
        repository: 'National Archives',
      },
      {
        id: 'src_oral_history',
        citation: 'Oral history interview with Elena Alder and Alice Smith (recorded 2024)',
        author: 'Alice Marie Smith',
        publisher: 'Family Archive of Arthur James Alder',
        source_type: 'oral_history',
        repository: 'Private collection of Elena Alder',
      },
    ];

    const dual = compileArchiveDual({
      people,
      events,
      places: SYNTHETIC_PLACES,
      sources,
      kinship: SYNTHETIC_KINSHIP,
      media: SYNTHETIC_MEDIA,
      siteConfig: SYNTHETIC_CONFIG,
      generatedAt: '2026-11-24T00:00:00.000Z',
    });

    // Public mode: mixed living event clears citation_detail, claimed_date, scan_title, scan_url, caption
    const pubMixed = dual.publicResult.bundle.events.find((e) => e.id === 'evt_1985_mixed_marriage');
    expect(pubMixed?.sources).toEqual([{ source_id: 'src_census_1880', confidence: 'high' }]);
    expect(pubMixed?.photo_url).toBeUndefined();
    expect(pubMixed?.photo_placeholder_caption).toBeUndefined();

    // Private mode: living event ALSO clears citation_detail, claimed_date, scan_title, scan_url, caption
    const privMixed = dual.privateResult.bundle.events.find((e) => e.id === 'evt_1985_mixed_marriage');
    expect(privMixed?.edtf_date).toBe('1985');
    expect(privMixed?.place_id).toBeNull();
    expect(privMixed?.sources).toEqual([{ source_id: 'src_census_1880', confidence: 'high' }]);
    expect(privMixed?.photo_placeholder_caption).toBeUndefined();

    // Public mode: deceased-only event scrubs living full names in citation_detail & scan_title
    const pubDeceased = dual.publicResult.bundle.events.find(
      (e) => e.id === 'evt_1875_deceased_citing_living'
    );
    expect(pubDeceased?.sources[0]?.citation_detail).toBe('Photocopied from bible kept by Living and Living');
    expect(pubDeceased?.sources[0]?.scan_title).toBe('Scan contributed by Living');

    // Public mode: sources scrub living exact + derived names, preserve deceased homonym and historical surnames
    const pubCensus = dual.publicResult.bundle.sources.find((s) => s.id === 'src_census_1880');
    expect(pubCensus?.citation).toBe(
      '1880 United States Federal Census, Alder County, Ohio — Arthur Alder household'
    );
    const pubOral = dual.publicResult.bundle.sources.find((s) => s.id === 'src_oral_history');
    expect(pubOral?.citation).toBe('Oral history interview with Living and Living (recorded 2024)');
    expect(pubOral?.author).toBe('Living');
    expect(pubOral?.publisher).toBe('Family Archive of Living');
    expect(pubOral?.repository).toBe('Private collection of Living');

    // Private mode: sources preserve names and raw caller input was never mutated
    const privOral = dual.privateResult.bundle.sources.find((s) => s.id === 'src_oral_history');
    expect(privOral?.citation).toBe(
      'Oral history interview with Elena Alder and Alice Smith (recorded 2024)'
    );
    expect(sources[1]?.citation).toBe(
      'Oral history interview with Elena Alder and Alice Smith (recorded 2024)'
    );

    // Write-time sanitizer clears living event citation_detail/claimed_date/scan_title/scan_url
    const livingIds = new Set(['per_elena_alder']);
    const sanitizedLiving = sanitizeEventForWrite(events[events.length - 2]!, livingIds);
    expect(sanitizedLiving.sources).toEqual([{ source_id: 'src_census_1880', confidence: 'high' }]);
    expect(sanitizedLiving.photo_placeholder_caption).toBeUndefined();

    const sanitizedKeepScans = sanitizeEventForWrite(events[events.length - 2]!, livingIds, {
      stripLivingPortraits: false,
    });
    expect(sanitizedKeepScans.sources).toEqual([
      {
        source_id: 'src_census_1880',
        confidence: 'high',
        scan_url: '/media/scans/license-4421.jpg',
      },
    ]);

    // Incremental patchCompiledBundle parity when a person transitions from deceased -> living
    const basePublic = compileArchive({
      people: [SYNTHETIC_PEOPLE[0]!, SYNTHETIC_PEOPLE[1]!],
      events: [SYNTHETIC_EVENTS[0]!],
      places: SYNTHETIC_PLACES,
      sources: [
        {
          id: 'src_clara_interview',
          citation: 'Interview with Clara Mercer in Riverdale',
          source_type: 'oral_history',
        },
      ],
      kinship: [],
      siteConfig: SYNTHETIC_CONFIG,
      mode: 'public',
      generatedAt: '2026-11-24T00:00:00.000Z',
    }).bundle;
    expect(basePublic.sources[0]?.citation).toBe('Interview with Clara Mercer in Riverdale');

    const patchedPublic = patchCompiledBundle(
      basePublic,
      [
        {
          entity_type: 'person',
          entity_id: 'per_clara_mercer',
          action: 'update',
          after_json: { ...SYNTHETIC_PEOPLE[1]!, is_living: true, death_edtf: '' },
        },
      ],
      SYNTHETIC_CONFIG,
      'public',
      { generatedAt: '2026-11-25T00:00:00.000Z' }
    );
    expect(patchedPublic.sources[0]?.citation).toBe('Interview with Living in Riverdale');

    // Direct helper coverage for redactSingleEvent (deceased event), redactSingleSource, filterSourcesForPrivacy
    const directRedacted = redactSingleEvent(
      dual.privateResult.bundle.events.find((e) => e.id === 'evt_1875_deceased_citing_living')!,
      new Set(),
      /Alice Smith/g,
      'public'
    );
    expect(directRedacted?.sources[0]?.citation_detail).toBe(
      'Photocopied from bible kept by Living and Elena Alder'
    );
    const directSource = redactSingleSource(sources[1]!, /Elena Alder/g, 'private', { clone: false });
    expect(directSource).toBe(sources[1]);
    const filteredSources = filterSourcesForPrivacy(sources, /Elena Alder/g, 'public');
    expect(filteredSources[1]?.citation).toBe(
      'Oral history interview with Living and Alice Smith (recorded 2024)'
    );
    const directFilter = applyPrivacyFilter(people, [], [], 'public', {
      privacy: SYNTHETIC_CONFIG.privacy,
      sources,
    });
    expect(directFilter.sources?.[1]?.citation).toBe(
      'Oral history interview with Living and Living (recorded 2024)'
    );
  });
});
