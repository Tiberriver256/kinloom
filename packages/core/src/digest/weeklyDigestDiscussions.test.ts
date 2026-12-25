import { describe, expect, it } from 'vitest';
import {
  compileArchive,
  parseKinloomConfig,
  type RawPerson,
  type StoredDiscussionThreadWithComments,
} from '../index.js';
import { compileWeeklyDigest, MAX_DIGEST_DISCUSSION_ITEMS } from './compileWeeklyDigest.js';

const SITE_CONFIG = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder Family',
    gedcomSourceName: 'ALDER_DIGEST_TEST',
  },
});

const RAW_PEOPLE: RawPerson[] = [
  {
    id: 'per_arthur',
    slug: 'arthur-alder',
    full_name: 'Arthur Alder',
    given_name: 'Arthur',
    surname: 'Alder',
    alt_names: [],
    sex: 'M',
    is_living: false,
    lineage_group: 'alder',
    birth_edtf: '1884-03-14',
    death_edtf: '1962-11-02',
    portrait_url: null,
  },
  {
    id: 'per_living',
    slug: 'maren-alder-living',
    full_name: 'Maren Secret Alder',
    given_name: 'Maren',
    surname: 'Alder',
    alt_names: [],
    sex: 'F',
    is_living: true,
    lineage_group: 'alder',
    birth_edtf: '1994-07-04',
    death_edtf: '',
    portrait_url: null,
  },
];

function makePublicBundle() {
  return compileArchive({
    people: RAW_PEOPLE,
    places: [
      {
        id: 'plc_mill',
        slug: 'cedar-falls-mill',
        name: 'Cedar Falls Mill',
        full_name: 'Cedar Falls Mill, Oregon',
        place_type: 'homestead',
        parent_id: null,
        lat: 44.5,
        lng: -123.2,
      },
    ],
    sources: [],
    events: [],
    media: [],
    narratives: [],
    kinship: [],
    siteConfig: SITE_CONFIG,
    mode: 'public',
    referenceYear: 2026,
  }).bundle;
}

function makeThread(
  overrides: Partial<StoredDiscussionThreadWithComments> & { readonly thread_id: string }
): StoredDiscussionThreadWithComments {
  const createdAt = overrides.created_at ?? '2026-06-14T10:00:00.000Z';
  const updatedAt = overrides.updated_at ?? createdAt;
  return {
    thread_id: overrides.thread_id,
    entity_type: overrides.entity_type ?? 'person',
    entity_id: overrides.entity_id ?? 'per_arthur',
    revision_id: overrides.revision_id ?? 1,
    anchor_kind: (overrides.anchor ?? { kind: 'whole_entity', revision_id: 1 }).kind,
    anchor: overrides.anchor ?? { kind: 'whole_entity', revision_id: 1 },
    thread_kind: overrides.thread_kind ?? 'comment',
    status: overrides.status ?? 'open',
    notify_on_complete: overrides.notify_on_complete ?? false,
    claimed_by_email: null,
    claimed_by_name: null,
    resolution_summary: null,
    linked_sources: overrides.linked_sources ?? [],
    completed_at: null,
    completion_email_sent_at: null,
    completion_email_id: null,
    author_id: 'clara@example.com',
    author_key: 'act_clara',
    author_name: 'Clara Alder',
    created_at: createdAt,
    updated_at: updatedAt,
    deleted_at: null,
    comments: overrides.comments ?? [
      {
        comment_id: `cmt_${overrides.thread_id}_1`,
        thread_id: overrides.thread_id,
        author_id: 'clara@example.com',
        author_key: 'act_clara',
        author_name: 'Clara Alder',
        author_role: 'viewer',
        body_md: 'Does anyone have the 1910 census sheet for Arthur?',
        is_resolution: false,
        created_at: createdAt,
        edited_at: null,
        deleted_at: null,
      },
    ],
  };
}

describe('compileWeeklyDigest discussion activity section', () => {
  const windowStart = '2026-06-08T00:00:00.000Z';
  const windowEnd = '2026-06-15T00:00:00.000Z';

  it('compiles active discussions and open research requests into a non-empty digest even with zero wiki revisions', () => {
    const publicBundle = makePublicBundle();
    const digest = compileWeeklyDigest({
      publicBundle,
      rawPeople: RAW_PEOPLE,
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
      windowStart,
      windowEnd,
      revisions: [],
      batchesById: new Map(),
      discussionThreads: [
        makeThread({
          thread_id: 'thr_comment_1',
          thread_kind: 'comment',
          updated_at: '2026-06-14T18:00:00.000Z',
        }),
        makeThread({
          thread_id: 'thr_req_1',
          entity_type: 'place',
          entity_id: 'plc_mill',
          thread_kind: 'research_request',
          status: 'open',
          updated_at: '2026-06-13T12:00:00.000Z',
          comments: [
            {
              comment_id: 'cmt_req_1',
              thread_id: 'thr_req_1',
              author_id: 'clara@example.com',
              author_key: 'act_clara',
              author_name: 'Clara Alder',
              author_role: 'viewer',
              body_md: 'When did the Cedar Falls Mill close?',
              is_resolution: false,
              created_at: '2026-06-13T12:00:00.000Z',
              edited_at: null,
              deleted_at: null,
            },
          ],
        }),
      ],
    });

    expect(digest.isEmpty).toBe(false);
    expect(digest.discussionActivity).toBeDefined();
    expect(digest.discussionActivity!.openResearchCount).toBe(1);
    expect(digest.discussionActivity!.activeDiscussionCount).toBe(1);
    expect(digest.discussionActivity!.overflowCount).toBe(0);

    // Open research requests are prioritized first
    expect(digest.discussionActivity!.items[0]!.threadId).toBe('thr_req_1');
    expect(digest.discussionActivity!.items[0]!.title).toContain('Cedar Falls Mill');
    expect(digest.discussionActivity!.items[0]!.path).toBe(
      '/places/cedar-falls-mill?discussion=1&thread=thr_req_1'
    );
    expect(digest.discussionActivity!.items[1]!.threadId).toBe('thr_comment_1');
    expect(digest.discussionActivity!.items[1]!.path).toBe(
      '/person/arthur-alder?discussion=1&thread=thr_comment_1'
    );
  });

  it('excludes living-linked threads (incrementing excluded_summary.privacy) while redacting living mentions in comments on deceased ancestors', () => {
    const publicBundle = makePublicBundle();
    const digest = compileWeeklyDigest({
      publicBundle,
      rawPeople: RAW_PEOPLE,
      rawPlaces: [
        {
          id: 'plc_living_home',
          slug: 'living-home',
          name: 'Living Home',
          full_name: 'Living Home',
          place_type: 'homestead',
          parent_id: null,
          lat: null,
          lng: null,
          person_id: 'per_living',
        } as unknown as import('../index.js').Place,
      ],
      rawSources: [
        {
          id: 'src_living_doc',
          slug: 'living-doc',
          title: 'Living Document',
          source_type: 'original',
          repository: null,
          url: null,
          notes: '',
          person_ids: ['per_living'],
        } as unknown as import('../index.js').SourceRecord,
      ],
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
      windowStart,
      windowEnd,
      revisions: [],
      batchesById: new Map(),
      discussionThreads: [
        makeThread({
          thread_id: 'thr_living_entity',
          entity_type: 'person',
          entity_id: 'per_living',
          thread_kind: 'research_request',
          status: 'open',
          comments: [
            {
              comment_id: 'cmt_living_1',
              thread_id: 'thr_living_entity',
              author_id: 'clara@example.com',
              author_key: 'act_clara',
              author_name: 'Clara Alder',
              author_role: 'viewer',
              body_md: 'Question about Maren Secret Alder birth hospital.',
              is_resolution: false,
              created_at: '2026-06-14T10:00:00.000Z',
              edited_at: null,
              deleted_at: null,
            },
          ],
        }),
        makeThread({
          thread_id: 'thr_living_place',
          entity_type: 'place',
          entity_id: 'plc_living_home',
          thread_kind: 'comment',
        }),
        makeThread({
          thread_id: 'thr_living_source',
          entity_type: 'source',
          entity_id: 'src_living_doc',
          thread_kind: 'research_request',
        }),
        makeThread({
          thread_id: 'thr_living_mention',
          entity_type: 'person',
          entity_id: 'per_arthur',
          thread_kind: 'comment',
          comments: [
            {
              comment_id: 'cmt_mention_1',
              thread_id: 'thr_living_mention',
              author_id: 'clara@example.com',
              author_key: 'act_clara',
              author_name: 'Clara Alder',
              author_role: 'viewer',
              body_md: 'Maren Secret Alder has the original wedding photo in her attic.',
              is_resolution: false,
              created_at: '2026-06-14T11:00:00.000Z',
              edited_at: null,
              deleted_at: null,
            },
          ],
        }),
      ],
    });

    const items = digest.discussionActivity!.items;
    expect(items).toHaveLength(1);
    expect(digest.excluded_summary.privacy).toBe(3);
    expect(JSON.stringify(digest.discussionActivity)).not.toContain('per_living');
    expect(JSON.stringify(digest.discussionActivity)).not.toContain('thr_living_entity');
    expect(JSON.stringify(digest.discussionActivity)).not.toContain('plc_living_home');
    expect(JSON.stringify(digest.discussionActivity)).not.toContain('src_living_doc');

    const livingMentionItem = items.find((i) => i.threadId === 'thr_living_mention')!;
    expect(livingMentionItem.isLivingRedacted).toBe(true);
    expect(livingMentionItem.summary).toBeNull();
    expect(JSON.stringify(livingMentionItem)).not.toContain('Maren');
  });

  it('keeps the digest empty on a quiet week when only living-linked discussion threads exist', () => {
    const publicBundle = makePublicBundle();
    const digest = compileWeeklyDigest({
      publicBundle,
      rawPeople: RAW_PEOPLE,
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
      windowStart,
      windowEnd,
      revisions: [],
      batchesById: new Map(),
      discussionThreads: [
        makeThread({
          thread_id: 'thr_living_only',
          entity_type: 'person',
          entity_id: 'per_living',
          thread_kind: 'research_request',
          status: 'open',
        }),
      ],
    });

    expect(digest.isEmpty).toBe(true);
    expect(digest.totalSubstantiveItems).toBe(0);
    expect(digest.discussionActivity).toBeUndefined();
    expect(digest.excluded_summary.privacy).toBe(1);
  });

  it('uses /places/ fallback path when a place entity is absent from publicLinkByKey', () => {
    const publicBundle = makePublicBundle();
    const digest = compileWeeklyDigest({
      publicBundle,
      rawPeople: RAW_PEOPLE,
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
      windowStart,
      windowEnd,
      revisions: [],
      batchesById: new Map(),
      discussionThreads: [
        makeThread({
          thread_id: 'thr_unlisted_place',
          entity_type: 'place',
          entity_id: 'plc_unlisted',
          thread_kind: 'comment',
        }),
      ],
    });

    expect(digest.discussionActivity!.items[0]!.path).toBe(
      '/places/plc_unlisted?discussion=1&thread=thr_unlisted_place'
    );
  });

  it('caps rendered discussion items at MAX_DIGEST_DISCUSSION_ITEMS and tracks overflowCount', () => {
    const publicBundle = makePublicBundle();
    const threads: StoredDiscussionThreadWithComments[] = [];
    for (let i = 0; i < MAX_DIGEST_DISCUSSION_ITEMS + 3; i += 1) {
      threads.push(
        makeThread({
          thread_id: `thr_cap_${i}`,
          updated_at: `2026-06-14T1${i}:00:00.000Z`,
        })
      );
    }

    const digest = compileWeeklyDigest({
      publicBundle,
      rawPeople: RAW_PEOPLE,
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
      windowStart,
      windowEnd,
      revisions: [],
      batchesById: new Map(),
      discussionThreads: threads,
    });

    expect(digest.discussionActivity!.items).toHaveLength(MAX_DIGEST_DISCUSSION_ITEMS);
    expect(digest.discussionActivity!.overflowCount).toBe(3);
    expect(digest.discussionActivity!.activeDiscussionCount).toBe(MAX_DIGEST_DISCUSSION_ITEMS + 3);
  });
});
