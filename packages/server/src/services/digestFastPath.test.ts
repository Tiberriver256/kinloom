import {
  asBatchId,
  asRevisionId,
  buildLivingTextGuard,
  compileArchive,
  compileWeeklyDigest,
  type DigestRecipeInput,
  type MediaItem,
  type Narrative,
  parseKinloomConfig,
  type RawEvent,
  type RawPerson,
  type RevisionBatchMeta,
  type RevisionRecord,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { buildLivingTextGuardFast, compileWeeklyDigestFast } from './digestFastPath.js';

function makePerson(overrides: Partial<RawPerson>): RawPerson {
  return {
    id: 'per_1',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    alt_names: [],
    sex: 'M',
    is_living: false,
    lineage_group: 'direct',
    birth_edtf: '1884-02-12',
    death_edtf: '1958-10-03',
    portrait_url: null,
    ...overrides,
  };
}

function makeEvent(overrides: Partial<RawEvent>): RawEvent {
  return {
    id: 'evt_1',
    title: 'Marriage of Sidney Jones and Clara Jones',
    scope: 'family',
    event_kind: 'point_event',
    category: 'marriage',
    edtf_date: '1910-06-20',
    place_id: null,
    summary: 'Married in Springfield.',
    participants: [{ person_id: 'per_1', role: 'spouse' }],
    sources: [],
    ...overrides,
  };
}

describe('digestFastPath parity with @kinloom/core', () => {
  it('buildLivingTextGuardFast matches buildLivingTextGuard across identifiers, diacritics, given names, supersets, and touchedDeceasedPersonIds', () => {
    const rawPeople: RawPerson[] = [
      makePerson({
        id: 'per_dec_1',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        given_name: 'Sidney',
        surname: 'Jones',
      }),
      makePerson({
        id: 'per_dec_superset',
        slug: 'alex-garcia-sr',
        full_name: 'Alex Garcia Sr',
        given_name: 'Alex',
        surname: 'Garcia Sr',
      }),
      makePerson({
        id: 'per_dec_homonym',
        slug: 'morgan-lee-elder',
        full_name: 'Morgan Lee',
        given_name: 'Morgan',
        surname: 'Lee',
      }),
      makePerson({
        id: 'per_liv_1',
        slug: 'alex-garcia',
        full_name: 'Alex Garcia',
        given_name: 'Alex',
        surname: 'Garcia',
        alt_names: ['Lexi Garcia', 'Sunny'],
        is_living: true,
        birth_edtf: '1994-06-18',
        death_edtf: '',
      }),
      makePerson({
        id: 'per_liv_2',
        slug: 'elodie-obrien',
        full_name: "Élodie Marie O'Brien",
        given_name: 'Élodie Marie',
        surname: "O'Brien",
        alt_names: ["Elodie O'Brien"],
        is_living: true,
        birth_edtf: '1998-03-04',
        death_edtf: '',
      }),
      makePerson({
        id: 'per_liv_3',
        slug: 'morgan-lee',
        full_name: 'Morgan Lee',
        given_name: 'Morgan',
        surname: 'Lee',
        is_living: true,
        birth_edtf: '2001-01-01',
        death_edtf: '',
      }),
      makePerson({
        id: 'per_liv_cjk',
        slug: 'zhang-wei',
        full_name: '张伟',
        given_name: '张',
        surname: '伟',
        is_living: false,
        birth_edtf: '1990-07-04',
        death_edtf: '',
      }),
      makePerson({
        id: 'per_liv_derived',
        slug: 'riley-jordan-miller',
        full_name: 'Riley Jordan Miller',
        given_name: 'Riley Jordan',
        surname: 'Miller',
        is_living: true,
        birth_edtf: '1988-09-12',
        death_edtf: '',
      }),
    ];

    const refGuard = buildLivingTextGuard({ rawPeople, referenceYear: 2026 });
    const fastGuard = buildLivingTextGuardFast({ rawPeople, referenceYear: 2026 });

    expect([...fastGuard.livingPersonIds].sort()).toEqual([...refGuard.livingPersonIds].sort());
    expect([...fastGuard.livingSlugs].sort()).toEqual([...refGuard.livingSlugs].sort());

    const testSurfaces: Array<{ text: string; touched?: ReadonlySet<string> }> = [
      { text: '' },
      { text: '   ' },
      { text: 'The Jones Family Archive Weekly Updates — Jun 8 – Jun 15, 2026' },
      { text: 'Added 1910 census findings for Sidney Jones' },
      { text: 'Updated record per_liv_1 in archive' },
      { text: 'Check /person/elodie-obrien for updates' },
      { text: 'Mentioned elodie obrien in notes' },
      { text: 'Mentioned Aléx-Garcia in caption' },
      { text: 'Mentioned Lexi Garcia on photo back' },
      { text: 'Hosted by Sunny at the reunion' },
      { text: 'Hosted by \u017funny at the reunion' },
      { text: 'Wedding of Riley Miller in town' },
      { text: 'Historical note about 张伟' },
      { text: 'Updated Alex Garcia Sr census entry', touched: new Set(['per_dec_superset']) },
      { text: 'Updated Alex Garcia Sr census entry' },
      { text: 'Updated Morgan Lee census entry', touched: new Set(['per_dec_homonym']) },
      { text: 'Mentioned Elodie without surname' },
      {
        text: 'Mentioned Sidney Jones and Alex Garcia Sr',
        touched: new Set(['per_dec_1', 'per_dec_superset']),
      },
      { text: 'Mentioned Alex Garcia Sr and Alex', touched: new Set(['per_dec_superset']) },
    ];

    for (const tc of testSurfaces) {
      const opts = tc.touched ? { touchedDeceasedPersonIds: tc.touched } : undefined;
      expect(fastGuard.matches(tc.text, opts), `Mismatch on surface: ${JSON.stringify(tc)}`).toBe(
        refGuard.matches(tc.text, opts)
      );
    }

    // Verify lazy matcher / foldedMatcher getters match @kinloom/core shape
    expect(fastGuard.matcher.exactPattern?.source).toBe(refGuard.matcher.exactPattern?.source);
    expect(fastGuard.foldedMatcher.exactPattern?.source).toBe(refGuard.foldedMatcher.exactPattern?.source);
  });

  it('compileWeeklyDigestFast matches compileWeeklyDigest deeply across active revisions, living media/events, and recipes', () => {
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'The Jones Family Archive',
        familyName: 'Jones Family',
        gedcomSourceName: 'JONES_FAST_TEST',
      },
    });

    const rawPeople: RawPerson[] = [
      makePerson({
        id: 'per_dec_1',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        birth_edtf: '1884-06-20',
        death_edtf: '1958-10-03',
      }),
      makePerson({
        id: 'per_dec_2',
        slug: 'clara-jones',
        full_name: 'Clara Jones',
        given_name: 'Clara',
        surname: 'Jones',
        birth_edtf: '1888-06-22',
        death_edtf: '1965-06-25',
      }),
      makePerson({
        id: 'per_liv_1',
        slug: 'elodie-obrien',
        full_name: "Élodie Marie O'Brien",
        given_name: 'Élodie Marie',
        surname: "O'Brien",
        alt_names: ["Elodie O'Brien", 'Lexi Garcia'],
        is_living: true,
        birth_edtf: '1995-06-21',
        death_edtf: '',
      }),
      makePerson({
        id: 'per_liv_2',
        slug: 'zhang-wei',
        full_name: 'Zhang Wei',
        given_name: 'Zhang',
        surname: 'Wei',
        is_living: true,
        birth_edtf: '1992-01-10',
        death_edtf: '',
      }),
    ];

    const rawEvents: RawEvent[] = [
      makeEvent({
        id: 'evt_safe_wedding',
        title: 'Marriage of Sidney Jones and Clara Jones',
        edtf_date: '1910-06-23',
        participants: [
          { person_id: 'per_dec_1', role: 'spouse' },
          { person_id: 'per_dec_2', role: 'spouse' },
        ],
      }),
      makeEvent({
        id: 'evt_living',
        title: 'Graduation Celebration',
        edtf_date: '2018-06-24',
        participants: [{ person_id: 'per_liv_2', role: 'subject' }],
      }),
    ];

    const rawNarratives: Narrative[] = [
      {
        id: 'nar_safe',
        slug: 'grand-rapids-years',
        title: 'The Grand Rapids Years',
        kind: 'family_story',
        subject_person_id: 'per_dec_1',
        person_ids: ['per_dec_1'],
        place_ids: [],
        event_ids: [],
        source_ids: [],
        summary: 'Life in 1910.',
        body_md: 'Historical story.',
        updated_at: '2026-06-10T10:00:00.000Z',
      },
    ];

    const rawMedia: MediaItem[] = [
      {
        id: 'med_living_event',
        kind: 'family_photo',
        file: '/media/grad-2018.jpg',
        mime_type: 'image/jpeg',
        caption: 'Ceremony photo',
        event_id: 'evt_living',
      },
    ];

    const publicBundle = compileArchive({
      mode: 'public',
      referenceYear: 2026,
      siteConfig,
      people: rawPeople,
      events: rawEvents,
      places: [],
      sources: [],
      media: rawMedia,
      narratives: rawNarratives,
      kinship: [],
    }).bundle;

    const batchSafe = asBatchId('batch_safe');
    const batchLivingMedia = asBatchId('batch_living_media');
    const batchesById = new Map<string, RevisionBatchMeta>([
      [
        batchSafe,
        {
          batch_id: batchSafe,
          batch_group_id: null,
          title: 'Added 1910 census findings for Sidney Jones',
          notes: 'Verified microfilm reel #4.',
          change_kind: 'research',
          include_in_digest: true,
          author_id: 'editor@example.com',
          author_name: 'Editor One',
          author_type: 'human',
          revision_count: 1,
          created_at: '2026-06-10T10:00:00.000Z',
          updated_at: '2026-06-10T10:00:00.000Z',
          updated_by: 'editor@example.com',
          reverted_at: null,
        },
      ],
      [
        batchLivingMedia,
        {
          batch_id: batchLivingMedia,
          batch_group_id: null,
          title: 'Uploaded ceremony photo',
          notes: null,
          change_kind: 'addition',
          include_in_digest: true,
          author_id: 'editor@example.com',
          author_name: 'Editor One',
          author_type: 'human',
          revision_count: 1,
          created_at: '2026-06-11T10:00:00.000Z',
          updated_at: '2026-06-11T10:00:00.000Z',
          updated_by: 'editor@example.com',
          reverted_at: null,
        },
      ],
    ]);

    const revisions: RevisionRecord[] = [
      {
        revision_id: asRevisionId(10),
        parent_revision_id: null,
        batch_id: batchSafe,
        entity_type: 'person',
        entity_id: 'per_dec_1',
        action: 'update',
        summary: 'Updated Sidney Jones birth record',
        author_id: 'editor@example.com',
        author_name: 'Editor One',
        author_type: 'human',
        has_primary_source: true,
        created_at: '2026-06-10T10:00:00.000Z',
        before_json: toEntityPayload(rawPeople[0]!),
        after_json: toEntityPayload(rawPeople[0]!),
        reverted_revision_id: null,
      },
      {
        revision_id: asRevisionId(11),
        parent_revision_id: null,
        batch_id: batchLivingMedia,
        entity_type: 'media',
        entity_id: 'med_living_event',
        action: 'create',
        summary: 'Added ceremony photo',
        author_id: 'editor@example.com',
        author_name: 'Editor One',
        author_type: 'human',
        has_primary_source: true,
        created_at: '2026-06-11T10:00:00.000Z',
        before_json: null,
        after_json: toEntityPayload(rawMedia[0]!),
        reverted_revision_id: null,
      },
      {
        revision_id: asRevisionId(12),
        parent_revision_id: null,
        batch_id: null,
        entity_type: 'person',
        entity_id: 'per_dec_2',
        action: 'update',
        summary: 'Note mentioning Lexi Garcia from photo back',
        author_id: 'editor@example.com',
        author_name: 'Editor One',
        author_type: 'human',
        has_primary_source: true,
        change_kind: 'fix',
        include_in_digest: true,
        created_at: '2026-06-12T10:00:00.000Z',
        before_json: toEntityPayload(rawPeople[1]!),
        after_json: toEntityPayload(rawPeople[1]!),
        reverted_revision_id: null,
      },
    ];

    const recentRecipes: DigestRecipeInput[] = [
      {
        id: 'rec_1',
        slug: 'rye-bread',
        title: 'Grandma Rye Bread',
        summary: "Copied from index card by Élodie Marie O'Brien in 2024.",
        course: 'bread',
        source_era: '1910s',
        attributed_person_id: 'per_dec_2',
        created_at: '2026-06-12T10:00:00.000Z',
      },
      {
        id: 'rec_2',
        slug: 'apple-pie',
        title: 'Orchard Apple Pie',
        summary: 'Hand-written kitchen card.',
        course: 'dessert',
        source_era: '1920s',
        attributed_person_id: 'per_liv_2',
        created_at: '2026-06-13T10:00:00.000Z',
      },
    ];

    const sharedInput = {
      publicBundle,
      rawPeople,
      rawEvents,
      rawNarratives,
      rawMedia,
      siteConfig,
      referenceYear: 2026,
      windowStart: '2026-06-08T00:00:00.000Z',
      windowEnd: '2026-06-15T00:00:00.000Z',
      revisions,
      batchesById,
      recentRecipes,
    };

    const refDigest = compileWeeklyDigest({
      ...sharedInput,
      livingGuard: buildLivingTextGuard({ rawPeople, privacy: siteConfig.privacy, referenceYear: 2026 }),
    });
    const fastDigest = compileWeeklyDigestFast({
      ...sharedInput,
      livingGuard: buildLivingTextGuardFast({ rawPeople, privacy: siteConfig.privacy, referenceYear: 2026 }),
    });

    expect(fastDigest).toEqual(refDigest);
    // Double-check living media linked through evt_living was withheld fail-closed and recipes sorted newest-first
    expect(fastDigest.excluded_summary.privacy).toBe(2);
    expect(fastDigest.recipeBox?.[0]?.id).toBe('rec_2');
    expect(fastDigest.recipeBox?.[0]?.attributedAncestorName).toBeNull();
    expect(fastDigest.recipeBox?.[1]?.id).toBe('rec_1');
    expect(fastDigest.recipeBox?.[1]?.summary).toBe('Copied from index card by [Redacted] in 2024.');
  });
});
