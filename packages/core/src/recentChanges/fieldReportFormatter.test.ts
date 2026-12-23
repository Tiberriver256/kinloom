import { describe, expect, it, vi } from 'vitest';
import { compileArchive } from '../compileArchive.js';
import { asBatchId, asRevisionId } from '../contracts.js';
import { type ArchiveBundle, parseKinloomConfig, type RevisionRecord } from '../schemas/index.js';
import {
  type DuplicateEventWarning,
  detectDuplicateEventWarnings,
  type FeedGroupLike,
  formatBatchReportSummary,
  formatRevisionFieldLabel,
  formatRevisionHeadline,
  type ResolvedEntityLinkLike,
  resolveRevisionEntityName,
} from './fieldReportFormatter.js';

const SITE_CONFIG = parseKinloomConfig({
  site: {
    title: 'Barton Historical Archive',
    familyName: 'Barton',
    gedcomSourceName: 'BARTON_CORE_TEST',
  },
});

const { bundle: SAMPLE_BUNDLE } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  places: [
    {
      id: 'plc_oxford',
      slug: 'oxford-ma',
      name: 'Oxford',
      full_name: 'Oxford, Worcester County, Massachusetts',
      place_type: 'town',
      parent_id: null,
      lat: 42.11,
      lng: -71.86,
    },
  ],
  sources: [
    {
      id: 'src_census_1880',
      citation: '1880 U.S. Federal Census, Worcester County, MA',
      source_type: 'census',
      has_primary_source: true,
    },
  ],
  people: [
    {
      id: 'per_clara',
      slug: 'clara-barton',
      full_name: 'Clara Barton',
      given_name: 'Clara',
      surname: 'Barton',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1821-12-25',
      death_edtf: '1912-04-12',
      portrait_url: null,
    },
    {
      id: 'per_living',
      slug: 'jordan-barton',
      full_name: 'Jordan Barton',
      given_name: 'Jordan',
      surname: 'Barton',
      alt_names: [],
      sex: 'U',
      is_living: true,
      lineage_group: 'descendant',
      birth_edtf: '1998-05-01',
      death_edtf: '',
      portrait_url: null,
    },
  ],
  events: [
    {
      id: 'evt_1880_census_a',
      title: '1880 U.S. Federal Census',
      category: 'census',
      scope: 'family',
      event_kind: 'residence_anchor',
      edtf_date: '1880-06-01',
      place_id: 'plc_oxford',
      summary: 'Enumerated in Oxford.',
      participants: [{ person_id: 'per_clara', role: 'subject' }],
      sources: [{ source_id: 'src_census_1880', confidence: 'high' }],
    },
    {
      id: 'evt_1880_census_b',
      title: '1880 Census Household',
      scope: 'family',
      event_kind: 'point_event',
      edtf_date: '1880-06-15',
      place_id: 'plc_oxford',
      summary: 'Second household listing.',
      participants: [{ person_id: 'per_clara', role: 'subject' }],
      sources: [{ source_id: 'src_census_1880', confidence: 'medium' }],
    },
    {
      id: 'evt_1880_deed',
      title: '1880 Land Deed Transfer',
      category: 'property',
      scope: 'personal',
      event_kind: 'point_event',
      edtf_date: '1880-09-10',
      place_id: 'plc_oxford',
      summary: 'Recorded land deed.',
      participants: [{ person_id: 'per_clara', role: 'subject' }],
      sources: [{ source_id: 'src_census_1880', confidence: 'high' }],
    },
    {
      id: 'evt_world_1880',
      title: '1880 Rail Expansion',
      category: 'census',
      scope: 'national',
      event_kind: 'point_event',
      edtf_date: '1880-04-01',
      place_id: null,
      summary: 'National milestone.',
      participants: [],
      sources: [{ source_id: 'src_census_1880', confidence: 'high' }],
    },
  ],
  kinship: [],
  media: [],
  narratives: [],
});

function makeRev(overrides: Partial<RevisionRecord> & { revision_id: number }): RevisionRecord {
  return {
    batch_id: null,
    entity_type: 'person',
    entity_id: 'per_clara',
    parent_revision_id: null,
    action: 'update',
    reverted_revision_id: null,
    author_id: 'steward@example.org',
    author_name: 'Archive Steward',
    author_type: 'human',
    summary: 'Routine update',
    has_primary_source: true,
    before_json: null,
    after_json: null,
    created_at: '2026-04-01T12:00:00Z',
    ...overrides,
    revision_id: asRevisionId(overrides.revision_id),
  };
}

describe('core fieldReportFormatter', () => {
  it('formats direct, nested, and punctuation-only revision field labels', () => {
    expect(formatRevisionFieldLabel('birth_edtf')).toBe('Birth date');
    expect(formatRevisionFieldLabel('pronunciation.summary')).toBe('Pronunciation: Summary');
    expect(formatRevisionFieldLabel('custom_group.alt_names')).toBe('Custom group: Alternate names');
    expect(formatRevisionFieldLabel('custom_note_field')).toBe('Custom note field');
    expect(formatRevisionFieldLabel('...')).toBe('...');
  });

  it('resolves entity display names from link map, kinship payloads, payload fields, and fallbacks', () => {
    const links = new Map<string, ResolvedEntityLinkLike>([
      ['person:per_clara', { label: 'Clara Barton', to: '/person/clara-barton' }],
      ['person:per_living', { label: 'Living', to: null }],
    ]);

    expect(
      resolveRevisionEntityName(
        makeRev({ revision_id: 1, entity_type: 'person', entity_id: 'per_clara' }),
        links
      )
    ).toBe('Clara Barton');

    expect(
      resolveRevisionEntityName(
        makeRev({
          revision_id: 2,
          entity_type: 'kinship_edge',
          entity_id: 'kin_1',
          after_json: { from: 'per_clara', to: 'per_living', relation: 'parent' },
        }),
        links
      )
    ).toBe('Clara Barton → per_living (parent)');

    expect(
      resolveRevisionEntityName(
        makeRev({
          revision_id: 3,
          entity_type: 'kinship_edge',
          entity_id: 'kin_2',
          after_json: { from: 'per_unknown', to: 'per_clara' },
        }),
        links
      )
    ).toBe('per_unknown → Clara Barton');

    expect(
      resolveRevisionEntityName(
        makeRev({
          revision_id: 4,
          entity_type: 'source',
          entity_id: 'src_new',
          after_json: { citation: '1900 County Marriage Register' },
        }),
        links
      )
    ).toBe('1900 County Marriage Register');

    expect(
      resolveRevisionEntityName(
        makeRev({
          revision_id: 5,
          entity_type: 'person',
          entity_id: 'per_empty',
          after_json: { full_name: 'Living', title: '   ' },
        }),
        links
      )
    ).toBe('person (per_empty)');
  });

  it('formats headlines across create, update (0/1/2/3/4/5 fields), delete, restore, and revert actions', () => {
    const links = new Map<string, ResolvedEntityLinkLike>([
      ['person:per_clara', { label: 'Clara Barton', to: '/person/clara-barton' }],
      ['person:per_living', { label: 'Living', to: null }],
    ]);

    expect(
      formatRevisionHeadline(
        makeRev({
          revision_id: 10,
          entity_type: 'event',
          entity_id: 'evt_new',
          action: 'create',
          after_json: {
            title: '1880 Homestead Enumeration',
            participants: [null, { person_id: 'per_living' }, { person_id: 'per_clara' }],
          },
        }),
        links
      )
    ).toBe('Added event: 1880 Homestead Enumeration for Clara Barton');

    expect(
      formatRevisionHeadline(
        makeRev({
          revision_id: 11,
          entity_type: 'event',
          entity_id: 'evt_named',
          action: 'create',
          after_json: {
            title: 'Clara Barton Teaching Post',
            participants: [{ person_id: 'per_clara' }],
          },
        }),
        links
      )
    ).toBe('Added event: Clara Barton Teaching Post');

    expect(
      formatRevisionHeadline(
        makeRev({
          revision_id: 12,
          action: 'update',
          before_json: { full_name: 'Clara Barton' },
          after_json: { full_name: 'Clara Barton' },
        }),
        links
      )
    ).toBe('Updated Clara Barton');

    expect(
      formatRevisionHeadline(
        makeRev({
          revision_id: 13,
          action: 'update',
          before_json: { birth_edtf: '1821' },
          after_json: { birth_edtf: '1821-12-25' },
        }),
        links
      )
    ).toBe('Updated birth date for Clara Barton');

    expect(
      formatRevisionHeadline(
        makeRev({
          revision_id: 14,
          action: 'update',
          before_json: { birth_edtf: '1821', death_edtf: '1912' },
          after_json: { birth_edtf: '1821-12-25', death_edtf: '1912-04-12' },
        }),
        links
      )
    ).toBe('Updated birth date and death date for Clara Barton');

    expect(
      formatRevisionHeadline(
        makeRev({
          revision_id: 15,
          action: 'update',
          before_json: { birth_edtf: '1821', death_edtf: '1912', summary: 'A' },
          after_json: { birth_edtf: '1821-12-25', death_edtf: '1912-04-12', summary: 'B' },
        }),
        links
      )
    ).toBe('Updated birth date, death date, and summary for Clara Barton');

    expect(
      formatRevisionHeadline(
        makeRev({
          revision_id: 16,
          action: 'update',
          before_json: {
            birth_edtf: '1821',
            death_edtf: '1912',
            summary: 'A',
            surname: 'X',
            given_name: 'C',
          },
          after_json: {
            birth_edtf: '1821-12-25',
            death_edtf: '1912-04-12',
            summary: 'B',
            surname: 'Barton',
            given_name: 'Clara',
          },
        }),
        links
      )
    ).toContain('and 3 other fields for Clara Barton');

    expect(
      formatRevisionHeadline(
        makeRev({
          revision_id: 17,
          action: 'update',
          before_json: { birth_edtf: '1821', death_edtf: '1912', summary: 'A', surname: 'X' },
          after_json: {
            birth_edtf: '1821-12-25',
            death_edtf: '1912-04-12',
            summary: 'B',
            surname: 'Barton',
          },
        }),
        links
      )
    ).toContain('and 2 other fields for Clara Barton');

    expect(
      formatRevisionHeadline(
        makeRev({
          revision_id: 18,
          action: 'delete',
          entity_type: 'place',
          entity_id: 'plc_1',
          before_json: { name: 'Oxford' },
        }),
        links
      )
    ).toBe('Removed place: Oxford');

    expect(
      formatRevisionHeadline(
        makeRev({
          revision_id: 19,
          action: 'restore',
          entity_type: 'media',
          entity_id: 'med_1',
          after_json: { caption: 'Schoolhouse Photo' },
        }),
        links
      )
    ).toBe('Restored photo or document: Schoolhouse Photo');

    expect(formatRevisionHeadline(makeRev({ revision_id: 20, action: 'revert' }), links)).toBe(
      'Reverted an earlier edit on Clara Barton'
    );
  });

  it('aggregates batch summaries, touched-record priority, and batch/individual review stamps', () => {
    const links = new Map<string, ResolvedEntityLinkLike>([
      ['person:per_clara', { label: 'Clara Barton', to: '/person/clara-barton' }],
      ['place:plc_oxford', { label: 'Oxford', to: '/place/oxford-ma' }],
    ]);

    expect(formatBatchReportSummary([], links)).toEqual({
      headline: 'Research Field Report: 0 changes',
      touchedRecords: [],
      totalTouchedCount: 0,
      batchReview: null,
    });

    const batchReviewStamp = {
      target_kind: 'batch' as const,
      target_id: 'bat_1',
      reviewer_id: 'steward@example.org',
      reviewer_name: 'Steward',
      note: null,
      reviewed_at: '2026-04-02T00:00:00Z',
    };
    const indivReviewStamp = {
      target_kind: 'revision' as const,
      target_id: '21',
      reviewer_id: 'steward@example.org',
      reviewer_name: 'Steward',
      note: null,
      reviewed_at: '2026-04-02T00:00:00Z',
    };

    const batchId = asBatchId('bat_1');
    const summary = formatBatchReportSummary(
      [
        makeRev({
          revision_id: 21,
          batch_id: batchId,
          entity_type: 'source',
          entity_id: 'src_1',
          action: 'create',
          after_json: { citation: '1880 Census' },
          review: indivReviewStamp,
        }),
        makeRev({
          revision_id: 22,
          batch_id: batchId,
          entity_type: 'source',
          entity_id: 'src_2',
          action: 'create',
          after_json: { citation: '1890 Directory' },
          review: batchReviewStamp,
        }),
        makeRev({
          revision_id: 23,
          batch_id: batchId,
          entity_type: 'place',
          entity_id: 'plc_oxford',
          action: 'update',
        }),
        makeRev({
          revision_id: 24,
          batch_id: batchId,
          entity_type: 'person',
          entity_id: 'per_clara',
          action: 'update',
        }),
        makeRev({
          revision_id: 25,
          batch_id: batchId,
          entity_type: 'event',
          entity_id: 'evt_rm',
          action: 'delete',
          before_json: { title: 'Old Draft' },
        }),
        makeRev({
          revision_id: 26,
          batch_id: batchId,
          entity_type: 'narrative',
          entity_id: 'nar_1',
          action: 'restore',
          after_json: { title: 'Red Cross Notes' },
        }),
        makeRev({
          revision_id: 27,
          batch_id: batchId,
          entity_type: 'person',
          entity_id: 'per_clara',
          action: 'revert',
        }),
      ],
      links
    );

    expect(summary.headline).toContain('2 sources linked');
    expect(summary.headline).toContain('1 event removed');
    expect(summary.headline).toContain('1 narrative restored');
    expect(summary.headline).toContain('1 person reverted');
    expect(summary.totalTouchedCount).toBe(6);
    expect(summary.touchedRecords).toHaveLength(4);
    expect(summary.touchedRecords[0]?.key).toBe('person:per_clara');
    expect(summary.touchedRecords[1]?.key).toBe('place:plc_oxford');
    expect(summary.batchReview).toEqual(batchReviewStamp);

    const allIndiv = formatBatchReportSummary(
      [makeRev({ revision_id: 28, review: indivReviewStamp })],
      links
    );
    expect(allIndiv.batchReview).toEqual(indivReviewStamp);
  });

  it('detects duplicate same-year events across bundle and revision groups by category, stem, and Jaccard similarity', () => {
    const groups = [
      {
        key: 'grp_bundle',
        revisions: [
          makeRev({
            revision_id: 30,
            entity_type: 'event',
            entity_id: 'evt_1880_census_a',
            action: 'create',
            after_json: { title: '1880 U.S. Federal Census' },
          }),
          makeRev({
            revision_id: 31,
            entity_type: 'event',
            entity_id: 'evt_1880_census_b',
            action: 'update',
            after_json: { title: '1880 Census Household' },
          }),
          makeRev({
            revision_id: 32,
            entity_type: 'event',
            entity_id: 'evt_1880_deed',
            action: 'create',
            after_json: { title: '1880 Land Deed Transfer' },
          }),
          makeRev({
            revision_id: 33,
            entity_type: 'event',
            entity_id: 'evt_rev_only_a',
            action: 'create',
            after_json: {
              title: 'Oxford Town School Board Appointment',
              scope: 'personal',
              year: 1875,
              participants: [{ person_id: 'per_extra' }],
            },
          }),
          makeRev({
            revision_id: 34,
            entity_type: 'event',
            entity_id: 'evt_rev_only_b',
            action: 'create',
            after_json: {
              title: 'Oxford Town School Board Appointment Record',
              scope: 'family',
              edtf_date: '1875-05-02',
              participants: [{ person_id: 'per_extra' }],
            },
          }),
          makeRev({
            revision_id: 35,
            entity_type: 'event',
            entity_id: 'evt_rev_same_cat_a',
            action: 'create',
            after_json: {
              title: 'Alpha Entry',
              category: 'military',
              edtf_date: '1862-01-01',
              participants: [{ person_id: 'per_clara' }],
            },
          }),
          makeRev({
            revision_id: 36,
            entity_type: 'event',
            entity_id: 'evt_rev_same_cat_b',
            action: 'create',
            after_json: {
              title: 'Beta Entry',
              category: 'military',
              edtf_date: '1862-02-01',
              participants: [{ person_id: 'per_clara' }],
            },
          }),
          makeRev({
            revision_id: 37,
            entity_type: 'event',
            entity_id: 'evt_ignored_national',
            action: 'create',
            after_json: {
              title: 'National Rail',
              scope: 'national',
              edtf_date: '1880',
              participants: [{ person_id: 'per_clara' }],
            },
          }),
          makeRev({
            revision_id: 38,
            entity_type: 'event',
            entity_id: 'evt_ignored_nodate',
            action: 'create',
            after_json: {
              title: 'Undated Note',
              participants: [{ person_id: 'per_clara' }],
            },
          }),
          makeRev({
            revision_id: 39,
            entity_type: 'event',
            entity_id: 'evt_deleted',
            action: 'delete',
            before_json: { title: 'Deleted' },
          }),
        ],
      },
    ];

    const warnings = detectDuplicateEventWarnings(groups, SAMPLE_BUNDLE);
    const list = warnings.get('grp_bundle') ?? [];
    expect(list.length).toBe(3);
    expect(list.some((w) => w.firstEventId === 'evt_1880_census_a' && w.personSlug === 'clara-barton')).toBe(
      true
    );
    expect(list.some((w) => w.firstEventId === 'evt_rev_only_a' && w.personSlug === null)).toBe(true);
    expect(list.some((w) => w.firstEventId === 'evt_rev_same_cat_a')).toBe(true);

    // Null bundle still works purely from revisions
    const nullBundleWarnings = detectDuplicateEventWarnings(groups, null);
    expect((nullBundleWarnings.get('grp_bundle') ?? []).length).toBe(2);
  });

  it('returns an empty Map without iterating bundle.people or bundle.events when no event create/update revisions exist', () => {
    let peopleAccesses = 0;
    let eventsAccesses = 0;
    const guardedBundle = {
      ...SAMPLE_BUNDLE,
      get people() {
        peopleAccesses += 1;
        return SAMPLE_BUNDLE.people;
      },
      get events() {
        eventsAccesses += 1;
        return SAMPLE_BUNDLE.events;
      },
    } as ArchiveBundle;

    expect(detectDuplicateEventWarnings([], guardedBundle).size).toBe(0);
    expect(peopleAccesses).toBe(0);
    expect(eventsAccesses).toBe(0);

    const nonEventGroups: FeedGroupLike[] = [
      {
        key: 'grp_non_event',
        revisions: [
          makeRev({ revision_id: 100, entity_type: 'person', entity_id: 'per_clara', action: 'update' }),
          makeRev({
            revision_id: 101,
            entity_type: 'event',
            entity_id: 'evt_1880_census_a',
            action: 'delete',
          }),
          makeRev({
            revision_id: 102,
            entity_type: 'event',
            entity_id: 'evt_1880_census_b',
            action: 'revert',
          }),
        ],
      },
    ];
    expect(detectDuplicateEventWarnings(nonEventGroups, guardedBundle).size).toBe(0);
    expect(peopleAccesses).toBe(0);
    expect(eventsAccesses).toBe(0);
  });

  it('skips untouched archive buckets and tokenizes each candidate title at most once in large active buckets', () => {
    let untouchedTitleReads = 0;
    let untouchedCategoryReads = 0;

    const { bundle: compiledBundle } = compileArchive({
      siteConfig: SITE_CONFIG,
      mode: 'public',
      places: [],
      sources: [],
      people: SAMPLE_BUNDLE.people.map((p) => ({
        id: p.id,
        slug: p.slug,
        full_name: p.full_name,
        given_name: p.given_name,
        surname: p.surname,
        alt_names: [...p.alt_names],
        sex: p.sex,
        is_living: p.is_living,
        lineage_group: p.lineage_group,
        birth_edtf: p.birth_edtf,
        death_edtf: p.death_edtf,
        portrait_url: p.portrait_url,
      })),
      events: [
        ...Array.from({ length: 12 }, (_, idx) => ({
          id: `evt_active_${String(idx).padStart(2, '0')}`,
          title: `Oxford Township Parcel Ledger Alpha${idx} Beta${idx} Gamma${idx}`,
          category: '',
          scope: 'family' as const,
          event_kind: 'point_event' as const,
          edtf_date: `1880-03-${String(idx + 1).padStart(2, '0')}`,
          place_id: null,
          summary: 'Synthetic active bucket event.',
          participants: [{ person_id: 'per_clara', role: 'subject' }],
          sources: [],
        })),
        ...Array.from({ length: 4 }, (_, idx) => ({
          id: `evt_untouched_${idx}`,
          title: '1895 Census Duplicate Title',
          category: 'census',
          scope: 'family' as const,
          event_kind: 'point_event' as const,
          edtf_date: '1895-06-01',
          place_id: null,
          summary: 'Synthetic untouched bucket event.',
          participants: [{ person_id: 'per_untouched', role: 'subject' }],
          sources: [],
        })),
      ],
      kinship: [],
      media: [],
      narratives: [],
    });

    const activeEvents = compiledBundle.events.filter((ev) => ev.id.startsWith('evt_active_'));
    const untouchedEvents = compiledBundle.events
      .filter((ev) => ev.id.startsWith('evt_untouched_'))
      .map((ev) => {
        const guarded = { ...ev };
        Object.defineProperty(guarded, 'title', {
          enumerable: true,
          get() {
            untouchedTitleReads += 1;
            return '1895 Census Duplicate Title';
          },
        });
        Object.defineProperty(guarded, 'category', {
          enumerable: true,
          get() {
            untouchedCategoryReads += 1;
            return 'census';
          },
        });
        return guarded;
      });

    const bundle: ArchiveBundle = {
      ...compiledBundle,
      events: [...activeEvents, ...untouchedEvents],
    };

    // Touch 4 of the 12 active events: 38 pairs checked, 12 distinct candidates
    const groups: FeedGroupLike[] = [
      {
        key: 'grp_large_active',
        revisions: activeEvents.slice(0, 4).map((ev, idx) =>
          makeRev({
            revision_id: 200 + idx,
            entity_type: 'event',
            entity_id: ev.id,
            action: 'update',
            after_json: { title: ev.title },
          })
        ),
      },
    ];

    const replaceAllSpy = vi.spyOn(String.prototype, 'replaceAll');
    try {
      const warnings = detectDuplicateEventWarnings(groups, bundle);
      expect(warnings.size).toBe(0);
      expect(untouchedTitleReads).toBe(0);
      expect(untouchedCategoryReads).toBe(0);
      expect(replaceAllSpy.mock.calls.length).toBeLessThanOrEqual(activeEvents.length);
    } finally {
      replaceAllSpy.mockRestore();
    }
  });

  it('matches the reference full-archive implementation across mixed bundle, revision-only, null-bundle, and multi-event bucket scenarios', () => {
    const milestoneRe = /\b(census|birth|born|death|died|burial|marriage|married|residence|draft)\b/gi;
    const milestoneMap: Readonly<Record<string, string>> = {
      census: 'census',
      birth: 'birth',
      born: 'birth',
      death: 'death',
      died: 'death',
      burial: 'burial',
      marriage: 'marriage',
      married: 'marriage',
      residence: 'residence',
      draft: 'draft',
    };
    const stopWords = new Set([
      'a',
      'an',
      'and',
      'at',
      'by',
      'for',
      'from',
      'in',
      'of',
      'on',
      'or',
      'the',
      'to',
      'with',
    ]);

    const refExtractYear = (raw: unknown): number | null => {
      if (typeof raw === 'number' && Number.isInteger(raw)) return raw;
      if (typeof raw !== 'string') return null;
      const m = /^(\d{4})/.exec(raw.trim());
      return m ? Number(m[1]) : null;
    };

    const refDetect = (
      groups: readonly FeedGroupLike[],
      bundle: ArchiveBundle | null
    ): Map<string, readonly DuplicateEventWarning[]> => {
      interface RefCandidate {
        id: string;
        title: string;
        category: string;
        year: number;
        primaryPersonId: string;
      }
      const candidatesById = new Map<string, RefCandidate>();
      const peopleById = new Map<string, { fullName: string; slug: string }>();

      if (bundle) {
        for (const p of bundle.people) {
          peopleById.set(p.id, { fullName: p.full_name, slug: p.slug });
        }
        for (const ev of bundle.events) {
          if (ev.scope !== 'personal' && ev.scope !== 'family') continue;
          const year = ev.year ?? refExtractYear(ev.edtf_date);
          const primaryPersonId = ev.participants[0]?.person_id;
          if (year === null || !primaryPersonId) continue;
          candidatesById.set(ev.id, {
            id: ev.id,
            title: ev.title || ev.id,
            category: (ev.category || '').trim().toLowerCase(),
            year,
            primaryPersonId,
          });
        }
      }

      for (const group of groups) {
        for (const rev of group.revisions) {
          if (rev.entity_type !== 'event' || (rev.action !== 'create' && rev.action !== 'update')) continue;
          if (candidatesById.has(rev.entity_id) || !rev.after_json) continue;
          const scope = rev.after_json['scope'];
          if (scope !== undefined && scope !== 'personal' && scope !== 'family') continue;
          const year = refExtractYear(rev.after_json['edtf_date'] ?? rev.after_json['year']);
          const participants = Array.isArray(rev.after_json['participants'])
            ? rev.after_json['participants']
            : [];
          const firstParticipant = participants[0];
          const primaryPersonId =
            typeof firstParticipant === 'object' &&
            firstParticipant !== null &&
            typeof (firstParticipant as Record<string, unknown>)['person_id'] === 'string'
              ? String((firstParticipant as Record<string, unknown>)['person_id'])
              : null;
          if (year === null || !primaryPersonId) continue;
          const title =
            typeof rev.after_json['title'] === 'string' && rev.after_json['title'].trim().length > 0
              ? rev.after_json['title'].trim()
              : rev.entity_id;
          const category =
            typeof rev.after_json['category'] === 'string'
              ? rev.after_json['category'].trim().toLowerCase()
              : '';
          candidatesById.set(rev.entity_id, { id: rev.entity_id, title, category, year, primaryPersonId });
        }
      }

      const buckets = new Map<string, RefCandidate[]>();
      for (const candidate of candidatesById.values()) {
        const key = `${candidate.primaryPersonId}:${candidate.year}`;
        const existing = buckets.get(key);
        if (existing) existing.push(candidate);
        else buckets.set(key, [candidate]);
      }

      const stemsOf = (title: string): Set<string> => {
        const stems = new Set<string>();
        milestoneRe.lastIndex = 0;
        let m = milestoneRe.exec(title);
        while (m !== null) {
          const mapped = m[1] ? milestoneMap[m[1].toLowerCase()] : undefined;
          if (mapped) stems.add(mapped);
          m = milestoneRe.exec(title);
        }
        return stems;
      };
      const tokensOf = (title: string): Set<string> =>
        new Set(
          title
            .toLowerCase()
            .replaceAll(/[^a-z0-9]+/g, ' ')
            .trim()
            .split(/\s+/)
            .filter((t) => t.length > 1 && !stopWords.has(t))
        );
      const isDup = (a: RefCandidate, b: RefCandidate): boolean => {
        if (a.category.length > 0 && a.category === b.category) return true;
        const sa = stemsOf(a.title);
        const sb = stemsOf(b.title);
        for (const s of sa) {
          if (sb.has(s)) return true;
        }
        const ta = tokensOf(a.title);
        const tb = tokensOf(b.title);
        if (ta.size === 0 || tb.size === 0) return false;
        let inter = 0;
        for (const t of ta) {
          if (tb.has(t)) inter += 1;
        }
        const union = ta.size + tb.size - inter;
        return union > 0 && inter / union >= 0.6;
      };

      const warningsByEventId = new Map<string, DuplicateEventWarning[]>();
      for (const bucket of buckets.values()) {
        if (bucket.length < 2) continue;
        const sorted = bucket.toSorted((a, b) => a.id.localeCompare(b.id));
        for (let i = 0; i < sorted.length; i += 1) {
          for (let j = i + 1; j < sorted.length; j += 1) {
            const first = sorted[i];
            const second = sorted[j];
            if (!first || !second || !isDup(first, second)) continue;
            const person = peopleById.get(first.primaryPersonId);
            const warning: DuplicateEventWarning = {
              key: `${first.primaryPersonId}:${first.year}:${first.id}:${second.id}`,
              year: first.year,
              personId: first.primaryPersonId,
              personName: person?.fullName ?? first.primaryPersonId,
              personSlug: person?.slug ?? null,
              firstEventId: first.id,
              firstTitle: first.title,
              secondEventId: second.id,
              secondTitle: second.title,
            };
            for (const eventId of [first.id, second.id]) {
              const list = warningsByEventId.get(eventId);
              if (list) list.push(warning);
              else warningsByEventId.set(eventId, [warning]);
            }
          }
        }
      }

      const out = new Map<string, DuplicateEventWarning[]>();
      for (const group of groups) {
        const seen = new Set<string>();
        const attached: DuplicateEventWarning[] = [];
        for (const rev of group.revisions) {
          if (rev.entity_type !== 'event' || (rev.action !== 'create' && rev.action !== 'update')) continue;
          const list = warningsByEventId.get(rev.entity_id);
          if (!list) continue;
          for (const warning of list) {
            if (!seen.has(warning.key)) {
              seen.add(warning.key);
              attached.push(warning);
            }
          }
        }
        if (attached.length > 0) out.set(group.key, attached);
      }
      return out;
    };

    const { bundle: mixedBundle } = compileArchive({
      siteConfig: SITE_CONFIG,
      mode: 'public',
      places: [],
      sources: [],
      people: [
        {
          id: 'per_clara',
          slug: 'clara-barton',
          full_name: 'Clara Barton',
          given_name: 'Clara',
          surname: 'Barton',
          alt_names: [],
          sex: 'F',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1821-12-25',
          death_edtf: '1912-04-12',
          portrait_url: null,
        },
        {
          id: 'per_sidney',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: [],
          sex: 'U',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1840',
          death_edtf: '1910',
          portrait_url: null,
        },
      ],
      events: [
        {
          id: 'evt_b_census_1',
          title: '1880 Federal Census Enumeration',
          category: 'census',
          scope: 'family',
          event_kind: 'point_event',
          edtf_date: '1880-06-01',
          place_id: null,
          summary: 'Bundle event 1.',
          participants: [{ person_id: 'per_clara', role: 'subject' }],
          sources: [],
        },
        {
          id: 'evt_b_census_2',
          title: '1880 Census Household Sheet',
          category: '',
          scope: 'personal',
          event_kind: 'point_event',
          edtf_date: '1880-06-12',
          place_id: null,
          summary: 'Bundle event 2.',
          participants: [{ person_id: 'per_clara', role: 'subject' }],
          sources: [],
        },
        {
          id: 'evt_b_census_3',
          title: '1880 Federal Census Roll',
          category: 'census',
          scope: 'family',
          event_kind: 'point_event',
          edtf_date: '1880-06-20',
          place_id: null,
          summary: 'Bundle event 3.',
          participants: [{ person_id: 'per_clara', role: 'subject' }],
          sources: [],
        },
        {
          id: 'evt_b_national_override',
          title: 'National Rail Note',
          category: '',
          scope: 'national',
          event_kind: 'point_event',
          edtf_date: '1880-01-01',
          place_id: null,
          summary: 'Invalid scope in bundle; revision has valid scope.',
          participants: [{ person_id: 'per_clara', role: 'subject' }],
          sources: [],
        },
        {
          id: 'evt_b_other_year',
          title: '1879 Clara Barton Letter',
          category: 'correspondence',
          scope: 'personal',
          event_kind: 'point_event',
          edtf_date: '1879-03-01',
          place_id: null,
          summary: 'Same active person, inactive year.',
          participants: [{ person_id: 'per_clara', role: 'subject' }],
          sources: [],
        },
        {
          id: 'evt_b_singleton',
          title: '1865 Relief Office Opening',
          category: 'work',
          scope: 'personal',
          event_kind: 'point_event',
          edtf_date: '1865-04-01',
          place_id: null,
          summary: 'Singleton touched bucket.',
          participants: [{ person_id: 'per_clara', role: 'subject' }],
          sources: [],
        },
        {
          id: 'evt_untouched_dup_1',
          title: '1870 Marriage Register',
          category: 'marriage',
          scope: 'family',
          event_kind: 'point_event',
          edtf_date: '1870-05-01',
          place_id: null,
          summary: 'Untouched bucket 1.',
          participants: [{ person_id: 'per_sidney', role: 'subject' }],
          sources: [],
        },
        {
          id: 'evt_untouched_dup_2',
          title: '1870 Married in County',
          category: 'marriage',
          scope: 'family',
          event_kind: 'point_event',
          edtf_date: '1870-05-02',
          place_id: null,
          summary: 'Untouched bucket 2.',
          participants: [{ person_id: 'per_sidney', role: 'subject' }],
          sources: [],
        },
      ],
      kinship: [],
      media: [],
      narratives: [],
    });

    const mixedGroups: FeedGroupLike[] = [
      {
        key: 'grp_mixed_1',
        revisions: [
          // Bundle precedence: title differs in revision, bundle must win
          makeRev({
            revision_id: 300,
            entity_type: 'event',
            entity_id: 'evt_b_census_2',
            action: 'update',
            after_json: {
              title: 'Completely Unrelated Revision Title',
              scope: 'personal',
              edtf_date: '1880-06-12',
              participants: [{ person_id: 'per_clara' }],
            },
          }),
          // Invalid bundle event overridden by valid revision
          makeRev({
            revision_id: 301,
            entity_type: 'event',
            entity_id: 'evt_b_national_override',
            action: 'update',
            after_json: {
              title: '1880 Census Supplemental Entry',
              scope: 'family',
              edtf_date: '1880-06-25',
              participants: [{ person_id: 'per_clara' }],
            },
          }),
          // First revision invalid (null after_json), second valid -> second should win
          makeRev({
            revision_id: 302,
            entity_type: 'event',
            entity_id: 'evt_rev_dup_a',
            action: 'create',
            after_json: null,
          }),
          makeRev({
            revision_id: 303,
            entity_type: 'event',
            entity_id: 'evt_rev_dup_a',
            action: 'update',
            after_json: {
              title: 'Oxford Homestead Orchard Harvest',
              scope: 'family',
              year: 1891,
              participants: [{ person_id: 'per_unknown_person' }],
            },
          }),
          // First valid revision must win over later revision for same entity_id
          makeRev({
            revision_id: 304,
            entity_type: 'event',
            entity_id: 'evt_rev_dup_b',
            action: 'create',
            after_json: {
              title: 'Oxford Homestead Orchard Harvest Record',
              scope: 'family',
              edtf_date: '1891-10-02',
              participants: [{ person_id: 'per_unknown_person' }],
            },
          }),
          makeRev({
            revision_id: 305,
            entity_type: 'event',
            entity_id: 'evt_rev_dup_b',
            action: 'update',
            after_json: {
              title: 'Later Unrelated Title',
              scope: 'family',
              edtf_date: '1899-01-01',
              participants: [{ person_id: 'per_clara' }],
            },
          }),
        ],
      },
      {
        key: 'grp_mixed_2',
        revisions: [
          makeRev({
            revision_id: 306,
            entity_type: 'event',
            entity_id: 'evt_b_census_1',
            action: 'create',
            after_json: {
              title: '1880 Federal Census Enumeration',
              category: 'census',
              scope: 'family',
              edtf_date: '1880-06-01',
              participants: [{ person_id: 'per_clara' }],
            },
          }),
          makeRev({
            revision_id: 308,
            entity_type: 'event',
            entity_id: 'evt_b_singleton',
            action: 'update',
            after_json: {
              title: '1865 Relief Office Opening',
              category: 'work',
              scope: 'personal',
              edtf_date: '1865-04-01',
              participants: [{ person_id: 'per_clara' }],
            },
          }),
        ],
      },
      {
        key: 'grp_invalid_only',
        revisions: [
          makeRev({
            revision_id: 307,
            entity_type: 'event',
            entity_id: 'evt_no_year',
            action: 'create',
            after_json: {
              title: 'No Year Event',
              scope: 'personal',
              participants: [{ person_id: 'per_clara' }],
            },
          }),
        ],
      },
    ];

    const scenarios: Array<{ groups: readonly FeedGroupLike[]; bundle: ArchiveBundle | null }> = [
      { groups: mixedGroups, bundle: mixedBundle },
      { groups: mixedGroups, bundle: null },
      { groups: [], bundle: mixedBundle },
      { groups: [mixedGroups[2]!], bundle: mixedBundle },
    ];

    for (const scenario of scenarios) {
      const actual = detectDuplicateEventWarnings(scenario.groups, scenario.bundle);
      const expected = refDetect(scenario.groups, scenario.bundle);
      expect(Array.from(actual.entries())).toEqual(Array.from(expected.entries()));
    }
  });
});
