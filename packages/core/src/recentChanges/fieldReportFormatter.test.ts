import { describe, expect, it } from 'vitest';
import { compileArchive } from '../compileArchive.js';
import { asBatchId, asRevisionId } from '../contracts.js';
import { parseKinloomConfig, type RevisionRecord } from '../schemas/index.js';
import {
  detectDuplicateEventWarnings,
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
});
