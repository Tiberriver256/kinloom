import { describe, expect, it } from 'vitest';
import {
  type ArchiveEvent,
  extractNarrativeCitations,
  isPreviewableCitationImage,
  type MediaItem,
  orderNarrativeSources,
  parseInlineCitationToken,
  resolveCitationMedia,
  type SourceRecord,
  validateArchive,
  validateNarrativeCitations,
} from './index.js';

const DEMO_SOURCES: SourceRecord[] = [
  {
    id: 'src_demo_census_1880',
    citation: '1880 U.S. Federal Census, Riverdale Township, Roll 42, Sheet 9.',
    source_type: 'census',
    repository: 'National Archives (NARA)',
  },
  {
    id: 'src_demo_marriage_1872',
    citation: 'Cedar County Marriage Register, Vol. 3, p. 14 (1872).',
    source_type: 'vital_record',
    repository: 'Cedar County Courthouse',
  },
  {
    id: 'src_demo_diary_1891',
    citation: 'Harriet Aldridge Farm Journal (1891).',
    source_type: 'family_memoir',
    repository: 'Family Archive',
  },
];

const DEMO_MEDIA: MediaItem[] = [
  {
    id: 'med_demo_scan_1',
    kind: 'record_scan',
    source_id: 'src_demo_census_1880',
    person_ids: ['per_other'],
    file: '/media/demo-census-other.jpg',
    caption: '1880 census sheet for neighboring household',
  },
  {
    id: 'med_demo_scan_subject',
    kind: 'record_scan',
    source_id: 'src_demo_census_1880',
    person_ids: ['per_subject'],
    file: '/media/demo-census-subject.jpg',
    caption: '1880 census sheet for subject household',
  },
  {
    id: 'med_demo_explicit_override',
    kind: 'document_scan',
    source_id: 'src_demo_diary_1891',
    person_ids: ['per_subject'],
    file: '/media/demo-diary-page.jpg',
    caption: 'Handwritten 1891 journal page',
  },
  {
    id: 'med_demo_event_photo',
    kind: 'milestone',
    person_ids: ['per_subject'],
    event_id: 'evt_demo_marriage',
    file: '/media/demo-marriage-church.jpg',
    caption: 'Stone chapel where the 1872 ceremony took place',
  },
  {
    id: 'med_demo_audio_only',
    kind: 'audio_oral_history',
    source_id: 'src_demo_audio',
    person_ids: ['per_subject'],
    file: '/media/demo-interview.mp3',
    mime_type: 'audio/mpeg',
    caption: 'Recorded oral history interview',
  },
  {
    id: 'med_demo_living_redacted',
    kind: 'portrait',
    source_id: 'src_demo_redacted',
    person_name: 'Living',
    file: '/media/demo-redacted.jpg',
    caption: 'Redacted portrait',
  },
];

const DEMO_EVENTS: Pick<ArchiveEvent, 'id' | 'participants' | 'sources'>[] = [
  {
    id: 'evt_demo_marriage',
    participants: [{ person_id: 'per_subject', role: 'spouse' }],
    sources: [{ source_id: 'src_demo_marriage_1872', confidence: 'high' }],
  },
];

describe('parseInlineCitationToken', () => {
  it('parses source-only and source-plus-media tokens and rejects malformed syntax', () => {
    expect(parseInlineCitationToken('[^src_demo_census_1880]')).toEqual({
      sourceId: 'src_demo_census_1880',
      mediaId: null,
      raw: '[^src_demo_census_1880]',
    });

    expect(parseInlineCitationToken('[^src_demo_census_1880|med_demo_scan_1]')).toEqual({
      sourceId: 'src_demo_census_1880',
      mediaId: 'med_demo_scan_1',
      raw: '[^src_demo_census_1880|med_demo_scan_1]',
    });

    expect(parseInlineCitationToken('[^]')).toBeNull();
    expect(parseInlineCitationToken('[^src_demo|]')).toBeNull();
    expect(parseInlineCitationToken('[^src with space]')).toBeNull();
    expect(parseInlineCitationToken('[regular link](https://example.org)')).toBeNull();
  });
});

describe('extractNarrativeCitations', () => {
  it('assigns 1-based numbers by first appearance, reuses numbers on repeats, and handles adjacent tokens', () => {
    const markdown = [
      'The household married in 1872[^src_demo_marriage_1872] and farmed near Riverdale.[^src_demo_census_1880][^src_demo_diary_1891]',
      '',
      'A later entry confirmed the census listing[^src_demo_census_1880|med_demo_scan_1] and wedding date.[^src_demo_marriage_1872]',
      '',
      'Literal syntax like `[^src_ignored_in_code]` inside code spans is ignored.',
    ].join('\n');

    const result = extractNarrativeCitations(markdown);

    expect(result.references).toEqual([
      { sourceId: 'src_demo_marriage_1872', number: 1, explicitMediaIds: [] },
      { sourceId: 'src_demo_census_1880', number: 2, explicitMediaIds: ['med_demo_scan_1'] },
      { sourceId: 'src_demo_diary_1891', number: 3, explicitMediaIds: [] },
    ]);
    expect(result.numberBySourceId.get('src_demo_marriage_1872')).toBe(1);
    expect(result.numberBySourceId.get('src_demo_census_1880')).toBe(2);
    expect(result.numberBySourceId.get('src_demo_diary_1891')).toBe(3);
    expect(result.occurrences.map((o) => [o.sourceId, o.mediaId, o.number])).toEqual([
      ['src_demo_marriage_1872', null, 1],
      ['src_demo_census_1880', null, 2],
      ['src_demo_diary_1891', null, 3],
      ['src_demo_census_1880', 'med_demo_scan_1', 2],
      ['src_demo_marriage_1872', null, 1],
    ]);
  });

  it('keeps numbering contiguous when filtering to known source IDs', () => {
    const markdown =
      'First[^src_missing] then valid[^src_demo_census_1880] and next[^src_demo_marriage_1872].';
    const known = new Set(['src_demo_census_1880', 'src_demo_marriage_1872']);

    const result = extractNarrativeCitations(markdown, { knownSourceIds: known });

    expect(result.references.map((r) => [r.sourceId, r.number])).toEqual([
      ['src_demo_census_1880', 1],
      ['src_demo_marriage_1872', 2],
    ]);
  });
});

describe('orderNarrativeSources', () => {
  it('places inline-cited sources first in footnote order and appends uncited source_ids', () => {
    const sourcesById = new Map(DEMO_SOURCES.map((s) => [s.id, s]));
    const markdown = 'Recorded in the diary[^src_demo_diary_1891] and census.[^src_demo_census_1880]';

    const ordered = orderNarrativeSources(
      markdown,
      ['src_demo_marriage_1872', 'src_demo_census_1880', 'src_demo_diary_1891'],
      sourcesById
    );

    expect(ordered.map((entry) => [entry.source.id, entry.footnoteNumber])).toEqual([
      ['src_demo_diary_1891', 1],
      ['src_demo_census_1880', 2],
      ['src_demo_marriage_1872', null],
    ]);
  });

  it('skips unknown narrativeSourceIds and handles markdown without citation tokens', () => {
    const sourcesById = new Map(DEMO_SOURCES.map((s) => [s.id, s]));
    const ordered = orderNarrativeSources(
      'Plain text without inline footnotes.',
      ['src_unknown', 'src_demo_census_1880', 'src_demo_census_1880'],
      sourcesById
    );
    expect(ordered.map((entry) => [entry.source.id, entry.footnoteNumber])).toEqual([
      ['src_demo_census_1880', null],
    ]);
  });
});

describe('resolveCitationMedia', () => {
  it('uses explicit media override when provided and previewable', () => {
    const picked = resolveCitationMedia(
      'src_demo_census_1880',
      'med_demo_explicit_override',
      DEMO_MEDIA,
      'per_subject',
      DEMO_EVENTS
    );
    expect(picked?.id).toBe('med_demo_explicit_override');
  });

  it('prefers direct source_id media linked to subjectPersonId before other source media', () => {
    const forSubject = resolveCitationMedia(
      'src_demo_census_1880',
      null,
      DEMO_MEDIA,
      'per_subject',
      DEMO_EVENTS
    );
    expect(forSubject?.id).toBe('med_demo_scan_subject');

    const withoutSubject = resolveCitationMedia('src_demo_census_1880', null, DEMO_MEDIA, null, DEMO_EVENTS);
    expect(withoutSubject?.id).toBe('med_demo_scan_1');
  });

  it('falls back to event-linked image media when no media carries source_id directly', () => {
    const picked = resolveCitationMedia(
      'src_demo_marriage_1872',
      null,
      DEMO_MEDIA,
      'per_subject',
      DEMO_EVENTS
    );
    expect(picked?.id).toBe('med_demo_event_photo');
  });

  it('supports extended event_ids arrays on media items during event fallback', () => {
    const multiEventMedia = [
      {
        id: 'med_demo_multi_evt',
        kind: 'milestone' as const,
        event_ids: ['evt_demo_marriage'],
        file: '/media/demo-multi.jpg',
        caption: 'Multi-event linked photo',
      },
    ];
    const picked = resolveCitationMedia(
      'src_demo_marriage_1872',
      null,
      multiEventMedia,
      'per_subject',
      DEMO_EVENTS
    );
    expect(picked?.id).toBe('med_demo_multi_evt');
  });

  it('excludes non-image and living-redacted media and returns null when no image exists', () => {
    expect(isPreviewableCitationImage(DEMO_MEDIA[4]!)).toBe(false);
    expect(isPreviewableCitationImage(DEMO_MEDIA[5]!)).toBe(false);
    expect(
      isPreviewableCitationImage({
        id: 'med_video',
        kind: 'video_story',
        file: '/media/story.mp4',
        caption: 'Video story',
      })
    ).toBe(false);
    expect(
      isPreviewableCitationImage({
        id: 'med_pdf_mime',
        kind: 'document_scan',
        mime_type: 'application/pdf',
        file: '/media/record-no-ext',
        caption: 'PDF scan',
      })
    ).toBe(false);
    expect(
      isPreviewableCitationImage({
        id: 'med_redacted_ext',
        kind: 'portrait',
        file: '/media/portrait.jpg',
        caption: 'Redacted',
        extensions: { living_redacted: true },
      })
    ).toBe(false);
    expect(
      isPreviewableCitationImage({
        id: 'med_empty_path',
        kind: 'record_scan',
        file: '   ',
        caption: 'Empty path',
      })
    ).toBe(false);
    expect(
      isPreviewableCitationImage({
        id: 'med_pdf_query',
        kind: 'document_scan',
        file: '/media/record.pdf?token=abc',
        caption: 'PDF with query',
      })
    ).toBe(false);
    expect(
      isPreviewableCitationImage({
        id: 'med_no_ext_image',
        kind: 'record_scan',
        file: '/media/scan-endpoint?size=thumb',
        caption: 'Extensionless scan',
      })
    ).toBe(true);

    expect(resolveCitationMedia('src_demo_census_1880')).toBeNull();
    expect(resolveCitationMedia('src_demo_audio', null, DEMO_MEDIA, 'per_subject', DEMO_EVENTS)).toBeNull();
    expect(
      resolveCitationMedia('src_demo_redacted', null, DEMO_MEDIA, 'per_subject', DEMO_EVENTS)
    ).toBeNull();
    expect(
      resolveCitationMedia('src_no_media_at_all', null, DEMO_MEDIA, 'per_subject', DEMO_EVENTS)
    ).toBeNull();
  });

  it('preserves first-match explicit override, subject-event priority, legacy person_id preference, and deduplication order', () => {
    const media = [
      {
        id: 'med_dup_id',
        kind: 'audio_oral_history' as const,
        file: '/media/dup.mp3',
        caption: 'Duplicate ID audio',
      },
      {
        id: 'med_dup_id',
        kind: 'record_scan' as const,
        file: '/media/dup.jpg',
        caption: 'Duplicate ID image',
      },
      {
        id: 'med_evt_other_1',
        kind: 'milestone' as const,
        event_id: 'evt_other',
        event_ids: ['evt_other', 'evt_subject'],
        person_id: 'per_other',
        file: '/media/evt-other.jpg',
        caption: 'Other event photo',
      },
      {
        id: 'med_evt_subject_legacy',
        kind: 'milestone' as const,
        event_id: 'evt_subject',
        event_ids: ['evt_subject'],
        person_id: 'per_subject',
        file: '/media/evt-subject.jpg',
        caption: 'Subject event photo',
      },
      {
        id: 'med_direct_fallback',
        kind: 'record_scan' as const,
        source_id: 'src_direct_only',
        person_ids: ['per_other'],
        file: '/media/direct-fallback.jpg',
        caption: 'Direct fallback scan',
      },
    ];

    const events: Pick<ArchiveEvent, 'id' | 'participants' | 'sources'>[] = [
      {
        id: 'evt_no_media',
        participants: [{ person_id: 'per_subject', role: 'principal' }],
        sources: [{ source_id: 'src_shared', confidence: 'high' }],
      },
      {
        id: 'evt_other',
        participants: [{ person_id: 'per_other', role: 'principal' }],
        sources: [
          { source_id: 'src_shared', confidence: 'high' },
          { source_id: 'src_shared', confidence: 'medium' },
        ],
      },
      {
        id: 'evt_subject',
        participants: [{ person_id: 'per_subject', role: 'principal' }],
        sources: [{ source_id: 'src_shared', confidence: 'high' }],
      },
    ];

    // Explicit ID whose first matching item is non-previewable falls through to direct source match.
    expect(resolveCitationMedia('src_direct_only', 'med_dup_id', media, 'per_unmatched', events)?.id).toBe(
      'med_direct_fallback'
    );

    // Subject-participating event takes priority over earlier non-subject event, and legacy person_id wins.
    expect(resolveCitationMedia('src_shared', null, media, 'per_subject', events)?.id).toBe(
      'med_evt_subject_legacy'
    );

    // Without a matching subject, the first event with previewable media wins in array order.
    expect(resolveCitationMedia('src_shared', null, media, null, events)?.id).toBe('med_evt_other_1');
    expect(resolveCitationMedia('src_shared', null, media, 'per_unmatched', events)?.id).toBe(
      'med_evt_other_1'
    );

    // Cache reuse when events are omitted across calls.
    expect(resolveCitationMedia('src_direct_only', null, media)?.id).toBe('med_direct_fallback');
    expect(resolveCitationMedia('src_direct_only', null, media, 'per_other')?.id).toBe('med_direct_fallback');
  });

  it('rebuilds the cached index when media or events arrays are mutated in place', () => {
    const mutableMedia: MediaItem[] = [
      {
        id: 'med_initial',
        kind: 'record_scan',
        source_id: 'src_initial',
        file: '/media/initial.jpg',
        caption: 'Initial scan',
      },
    ];
    const mutableEvents: Pick<ArchiveEvent, 'id' | 'participants' | 'sources'>[] = [];

    expect(resolveCitationMedia('src_initial', null, mutableMedia, null, mutableEvents)?.id).toBe(
      'med_initial'
    );
    expect(resolveCitationMedia('src_added_later', null, mutableMedia, null, mutableEvents)).toBeNull();

    mutableMedia.push({
      id: 'med_added_event_scan',
      kind: 'record_scan',
      event_id: 'evt_added_later',
      file: '/media/added-later.jpg',
      caption: 'Added later scan',
    });
    expect(resolveCitationMedia('src_added_later', null, mutableMedia, null, mutableEvents)).toBeNull();

    mutableEvents.push({
      id: 'evt_added_later',
      participants: [],
      sources: [{ source_id: 'src_added_later', confidence: 'high' }],
    });
    expect(resolveCitationMedia('src_added_later', null, mutableMedia, null, mutableEvents)?.id).toBe(
      'med_added_event_scan'
    );

    mutableEvents.push({
      id: 'evt_second_source',
      participants: [],
      sources: [{ source_id: 'src_second_event', confidence: 'high' }],
    });
    mutableMedia.push({
      id: 'med_second_event_scan',
      kind: 'record_scan',
      event_id: 'evt_second_source',
      file: '/media/second-event.jpg',
      caption: 'Second event scan',
    });
    expect(resolveCitationMedia('src_second_event', null, mutableMedia, null, mutableEvents)?.id).toBe(
      'med_second_event_scan'
    );
  });
});

describe('validateNarrativeCitations and validateArchive integration', () => {
  it('flags dangling inline source IDs and unknown explicit media IDs', () => {
    const errors = validateNarrativeCitations(
      [
        {
          id: 'nar_demo_empty',
        },
        {
          id: 'nar_demo_bio',
          body_md:
            'Valid[^src_demo_census_1880] and missing[^src_demo_missing] again[^src_demo_missing] plus bad media[^src_demo_census_1880|med_missing] again[^src_demo_census_1880|med_missing].',
        },
      ],
      new Set(['src_demo_census_1880']),
      new Set(['med_demo_scan_1'])
    );

    expect(errors).toEqual([
      "Narrative 'nar_demo_bio' cites unknown inline source_id 'src_demo_missing'.",
      "Narrative 'nar_demo_bio' cites unknown inline media_id 'med_missing' for source 'src_demo_census_1880'.",
    ]);

    const archiveCheck = validateArchive({
      people: [{ id: 'per_subject' }],
      sources: [{ id: 'src_demo_census_1880' }],
      media: [{ id: 'med_demo_scan_1', person_ids: ['per_subject'], source_id: 'src_demo_census_1880' }],
      narratives: [
        {
          id: 'nar_demo_bio',
          kind: 'biography',
          subject_person_id: 'per_subject',
          person_ids: ['per_subject'],
          place_ids: [],
          event_ids: [],
          source_ids: ['src_demo_census_1880'],
          body_md: 'Fact with dangling footnote[^src_unknown_token].',
        },
      ],
    });

    expect(archiveCheck.ok).toBe(false);
    expect(archiveCheck.errors).toEqual([
      "Narrative 'nar_demo_bio' cites unknown inline source_id 'src_unknown_token'.",
    ]);
  });
});
