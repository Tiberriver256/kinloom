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

  it('handles empty living populations, Unicode-only/Kelvin/punctuation tokens, shared anchor buckets, and all revision entity types', () => {
    // 1) Zero living people fast path
    const deceasedOnly: RawPerson[] = [
      makePerson({ id: 'per_d1', slug: 'sidney-jones', full_name: 'Sidney Jones', is_living: false }),
    ];
    const emptyGuard = buildLivingTextGuardFast({ rawPeople: deceasedOnly, referenceYear: 2026 });
    expect(emptyGuard.livingPersonIds.size).toBe(0);
    expect(emptyGuard.matches('Sidney Jones')).toBe(false);
    expect(emptyGuard.matcher.exactPattern).toBeNull();

    // 2) Unicode-only names, Kelvin sign (\u212a -> k), punctuation-only alt, shared surname buckets, cached deceased lookup
    const trickyPeople: RawPerson[] = [
      makePerson({
        id: 'per_d_safe',
        slug: 'clara-alder',
        full_name: 'Clara Alder',
        given_name: 'Clara',
        surname: 'Alder',
        is_living: false,
      }),
      makePerson({
        id: 'per_liv_a',
        slug: 'alex-alder',
        full_name: 'Alex Alder',
        given_name: 'Alex',
        surname: 'Alder',
        alt_names: ['---', '\u212aen'],
        is_living: true,
        birth_edtf: '1992',
        death_edtf: '',
      }),
      makePerson({
        id: 'per_liv_b',
        slug: 'taylor-alder',
        full_name: 'Taylor Alder',
        given_name: 'Taylor',
        surname: 'Alder',
        alt_names: ['Taylor A. Alder'],
        is_living: true,
        birth_edtf: '1995',
        death_edtf: '',
      }),
      makePerson({
        id: 'per_liv_cyr',
        slug: '',
        full_name: 'Иван Петров',
        given_name: 'Иван',
        surname: 'Петров',
        alt_names: ['Ваня Петров'],
        is_living: true,
        birth_edtf: '1997',
        death_edtf: '',
      }),
    ];
    const fastTricky = buildLivingTextGuardFast({ rawPeople: trickyPeople, referenceYear: 2026 });
    const refTricky = buildLivingTextGuard({ rawPeople: trickyPeople, referenceYear: 2026 });

    for (const surface of [
      'Mentioned Иван Петров in family letter',
      'Mentioned Ken from Kelvin fold',
      'Mentioned --- punctuation token',
      'Mentioned Taylor Alder and Alex Alder',
      'Plain deceased note about Clara Alder',
    ]) {
      expect(fastTricky.matches(surface), surface).toBe(refTricky.matches(surface));
    }

    // touchedDeceasedPersonIds with unknown ID + repeated lookup hits cache
    expect(
      fastTricky.matches('Updated Clara Alder', {
        touchedDeceasedPersonIds: new Set(['per_missing', 'per_d_safe']),
      })
    ).toBe(false);
    expect(
      fastTricky.matches('Updated Clara Alder again', {
        touchedDeceasedPersonIds: new Set(['per_missing', 'per_d_safe']),
      })
    ).toBe(false);

    // 3) compileWeeklyDigestFast with event, narrative, kinship_edge, source revisions, living alt_name in recipe source_era, invalid windowEnd
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_SYNTH' },
    });
    const publicBundle = compileArchive({
      mode: 'public',
      referenceYear: 2026,
      siteConfig,
      people: trickyPeople,
      events: [
        makeEvent({
          id: 'evt_liv',
          participants: [{ person_id: 'per_liv_a', role: 'principal' }],
        }),
      ],
      places: [],
      sources: [],
      media: [
        {
          id: 'med_1',
          kind: 'family_photo',
          file: '/media/p1.jpg',
          caption: 'Public photo',
          person_ids: ['per_d_safe'],
          event_id: 'evt_liv',
        },
      ],
      narratives: [
        {
          id: 'nar_1',
          slug: 'alder-story',
          title: 'Alder Story',
          kind: 'family_story',
          subject_person_id: 'per_d_safe',
          person_ids: ['per_d_safe'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          body_md: 'Story body.',
        },
      ],
      kinship: [],
    }).bundle;

    const multiRevs: RevisionRecord[] = [
      {
        revision_id: asRevisionId(20),
        parent_revision_id: null,
        batch_id: null,
        entity_type: 'event',
        entity_id: 'evt_liv',
        action: 'update',
        summary: 'Event update',
        author_id: 'editor@example.com',
        author_name: 'Editor',
        author_type: 'human',
        has_primary_source: true,
        include_in_digest: true,
        created_at: '2026-06-10T10:00:00.000Z',
        before_json: { participants: [{ person_id: 'per_liv_a', role: 'principal' }] },
        after_json: { participants: [{ person_id: 'per_liv_b', role: 'principal' }] },
        reverted_revision_id: null,
      },
      {
        revision_id: asRevisionId(21),
        parent_revision_id: null,
        batch_id: null,
        entity_type: 'narrative',
        entity_id: 'nar_1',
        action: 'update',
        summary: 'Narrative update',
        author_id: 'editor@example.com',
        author_name: 'Editor',
        author_type: 'human',
        has_primary_source: true,
        include_in_digest: true,
        created_at: '2026-06-11T10:00:00.000Z',
        before_json: { subject_person_id: 'per_d_safe', person_ids: ['per_liv_a'] },
        after_json: { subject_person_id: 'per_d_safe', person_ids: ['per_d_safe'] },
        reverted_revision_id: null,
      },
      {
        revision_id: asRevisionId(22),
        parent_revision_id: null,
        batch_id: null,
        entity_type: 'kinship_edge',
        entity_id: 'kin_1',
        action: 'create',
        summary: 'Kinship edge',
        author_id: 'editor@example.com',
        author_name: 'Editor',
        author_type: 'human',
        has_primary_source: true,
        include_in_digest: true,
        created_at: '2026-06-12T10:00:00.000Z',
        before_json: null,
        after_json: { from: 'per_d_safe', to: 'per_liv_a', relation: 'parent' },
        reverted_revision_id: null,
      },
      {
        revision_id: asRevisionId(23),
        parent_revision_id: null,
        batch_id: null,
        entity_type: 'source',
        entity_id: 'src_1',
        action: 'create',
        summary: 'Added 1900 census source',
        author_id: 'editor@example.com',
        author_name: 'Editor',
        author_type: 'human',
        has_primary_source: true,
        include_in_digest: true,
        created_at: '2026-06-12T12:00:00.000Z',
        before_json: null,
        after_json: { id: 'src_1', citation: '1900 Census', source_type: 'census' },
        reverted_revision_id: null,
      },
    ];

    const invalidWindowDigest = compileWeeklyDigestFast({
      publicBundle,
      rawPeople: trickyPeople,
      rawEvents: [
        makeEvent({ id: 'evt_liv', participants: [{ person_id: 'per_liv_a', role: 'principal' }] }),
      ],
      rawNarratives: [
        {
          id: 'nar_1',
          slug: 'alder-story',
          title: 'Alder Story',
          kind: 'family_story',
          subject_person_id: 'per_d_safe',
          person_ids: ['per_d_safe', 'per_liv_b'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          body_md: 'Story body.',
        },
      ],
      siteConfig,
      referenceYear: 2026,
      windowStart: '2026-06-08T00:00:00.000Z',
      windowEnd: 'not-a-valid-iso-date',
      revisions: multiRevs,
      batchesById: new Map(),
      recentRecipes: [
        {
          id: 'rec_alt',
          slug: 'oat-cake',
          title: 'Oat Cake',
          summary: '',
          course: 'dessert',
          source_era: 'Shared by Taylor A. Alder',
          attributed_person_id: null,
          created_at: '2026-06-12T10:00:00.000Z',
        },
      ],
    });
    expect(invalidWindowDigest.upcomingMilestones).toEqual([]);
  });

  it('exercises living guard lazy matchers, ID/slug hits, folded diacritic matches, and multi-word given-name deceased masking', () => {
    const people: RawPerson[] = [
      makePerson({
        id: 'per_dec_alex',
        slug: 'alex-mercer',
        full_name: 'Alex Mercer',
        given_name: 'Alex',
        surname: 'Mercer',
        is_living: false,
      }),
      makePerson({
        id: 'per_dec_place',
        slug: 'living',
        full_name: 'Living',
        given_name: 'Living',
        surname: '',
        is_living: false,
      }),
      makePerson({
        id: 'per_liv_alex',
        slug: 'alex-garcia-é',
        full_name: 'Alex Morgan García',
        given_name: 'Alex Morgan',
        surname: 'García',
        alt_names: ['Álex M. García', 'Al'],
        is_living: true,
        birth_edtf: '1993',
        death_edtf: '',
      }),
      makePerson({
        id: 'per_liv_sam',
        slug: 'sam-rivera',
        full_name: 'Sam Rivera',
        given_name: 'Sam',
        surname: 'Rivera',
        alt_names: [],
        is_living: true,
        birth_edtf: '1998',
        death_edtf: '',
      }),
    ];

    const guard = buildLivingTextGuardFast({ rawPeople: people, referenceYear: 2026 });

    // Empty / whitespace fast exit
    expect(guard.matches('')).toBe(false);
    expect(guard.matches('   \t\n  ')).toBe(false);

    // Lazy matcher getters (both cold and cached)
    expect(guard.matcher).toBe(guard.matcher);
    expect(guard.foldedMatcher).toBe(guard.foldedMatcher);

    // Direct ID match & folded slug match
    expect(guard.matches('Linked record per_liv_alex')).toBe(true);
    expect(guard.matches('Route /person/alex-garcia-e updated')).toBe(true);

    // Folded full & alt name match (accent stripped)
    expect(guard.matches('Photo of Alex Morgan Garcia')).toBe(true);
    expect(guard.matches('Note about Alex M. Garcia')).toBe(true);

    // Given-name match without touchedDeceasedPersonIds -> fail-closed true
    expect(guard.matches('Mentioned Alex in passing')).toBe(true);

    // Given-name match with touchedDeceasedPersonIds containing only placeholder/missing deceased -> true
    expect(
      guard.matches('Updated Alex Mercer biography', {
        touchedDeceasedPersonIds: new Set(['per_dec_place', 'per_nonexistent']),
      })
    ).toBe(true);

    // Given-name match masked completely by touched deceased full name -> false
    expect(
      guard.matches('Updated Alex Mercer biography', {
        touchedDeceasedPersonIds: new Set(['per_dec_alex']),
      })
    ).toBe(false);

    // Given-name match where a second living given name (Sam) remains after masking deceased Alex Mercer -> true
    expect(
      guard.matches('Updated Alex Mercer and Sam biography', {
        touchedDeceasedPersonIds: new Set(['per_dec_alex']),
      })
    ).toBe(true);
  });
});
