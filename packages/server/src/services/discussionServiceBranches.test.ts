import {
  asRevisionId,
  type CallerPrincipal,
  DiscussionThreadNotFoundError,
  type EntityReadStore,
  parseKinloomConfig,
  type StoredDiscussionThreadWithComments,
  type StoredEntityRow,
  type TransactionalEmailMessage,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts, InMemoryDiscussionStore } from '../adapters/inMemory.js';
import { KinloomHttpError } from '../errors.js';
import { DiscussionService } from './discussionService.js';
import { signDiscussionOptOutToken } from './researchCompletionEmail.js';

const TEST_SECRET = 'synthetic-discussion-branch-secret-0123456789';
const ORIGIN = 'https://archive.example.com';

const SITE_CONFIG = parseKinloomConfig({
  schemaVersion: 1,
  site: {
    title: 'Jones Family Archive',
    familyName: 'Jones',
    gedcomSourceName: 'JONES_DISCUSSION_BRANCHES',
  },
  brand: { canonicalUrl: ORIGIN },
  privacy: { livingCutoffYears: 110, stripLivingPortraits: true, referenceYear: 2026 },
});

const ADMIN: Extract<CallerPrincipal, { kind: 'user' }> = {
  kind: 'user',
  email: 'steward@example.org',
  display_name: 'Taylor Brown',
  role: 'admin',
};

const EDITOR: Extract<CallerPrincipal, { kind: 'user' }> = {
  kind: 'user',
  email: 'morgan@example.com',
  display_name: 'Morgan Lee',
  role: 'editor',
};

const VIEWER: Extract<CallerPrincipal, { kind: 'user' }> = {
  kind: 'user',
  email: 'alex@example.com',
  display_name: 'Alex Garcia',
  role: 'viewer',
};

const ANON: CallerPrincipal = { kind: 'anonymous' };

function makeThread(
  overrides: Partial<StoredDiscussionThreadWithComments> &
    Pick<StoredDiscussionThreadWithComments, 'thread_id' | 'entity_type' | 'entity_id'>
): StoredDiscussionThreadWithComments {
  const createdAt = overrides.created_at ?? '2026-06-10T10:00:00.000Z';
  return {
    thread_id: overrides.thread_id,
    entity_type: overrides.entity_type,
    entity_id: overrides.entity_id,
    revision_id: overrides.revision_id ?? 1,
    anchor_kind: overrides.anchor_kind ?? 'whole_entity',
    anchor: overrides.anchor ?? { kind: 'whole_entity', revision_id: 1 },
    thread_kind: overrides.thread_kind ?? 'research_request',
    status: overrides.status ?? 'open',
    author_id: overrides.author_id ?? VIEWER.email,
    author_key: overrides.author_key ?? 'u_alex',
    author_name: overrides.author_name ?? VIEWER.display_name,
    notify_on_complete: overrides.notify_on_complete ?? true,
    claimed_by_email: overrides.claimed_by_email ?? null,
    claimed_by_name: overrides.claimed_by_name ?? null,
    resolution_summary: overrides.resolution_summary ?? null,
    linked_sources: overrides.linked_sources ?? [],
    completion_email_sent_at: overrides.completion_email_sent_at ?? null,
    completion_email_id: overrides.completion_email_id ?? null,
    created_at: createdAt,
    updated_at: overrides.updated_at ?? createdAt,
    completed_at: overrides.completed_at ?? null,
    deleted_at: overrides.deleted_at ?? null,
    comments: overrides.comments ?? [
      {
        comment_id: `cmt_${overrides.thread_id}`,
        thread_id: overrides.thread_id,
        author_id: VIEWER.email,
        author_key: 'u_alex',
        author_name: VIEWER.display_name,
        author_role: 'viewer',
        body_md: 'Synthetic research question.',
        is_resolution: false,
        created_at: createdAt,
        edited_at: null,
        deleted_at: null,
      },
    ],
  };
}

async function seedBase(opts?: {
  mode?: 'private' | 'public';
  siteConfig?: typeof SITE_CONFIG;
  withoutBatchFetch?: boolean;
  withoutLinkedNarrativeMethod?: boolean;
  withoutLoadByTypes?: boolean;
  withoutSetOptOut?: boolean;
}) {
  const ports = createInMemoryServerPorts(opts?.siteConfig ?? SITE_CONFIG, {
    initialIso: '2026-06-15T12:00:00.000Z',
  });
  const discussionStore = new InMemoryDiscussionStore();
  const sentEmails: TransactionalEmailMessage[] = [];

  for (const user of [ADMIN, EDITOR, VIEWER]) {
    await ports.repository.upsertUser({
      email: user.email,
      display_name: user.display_name,
      role: user.role,
      added_by: 'bootstrap',
      added_at: '2026-01-01T00:00:00.000Z',
      last_login_at: '2026-06-01T00:00:00.000Z',
      research_email_opt_out: false,
    });
  }

  await ports.repository.commitAtomicMutations({
    batch_id: null,
    author: { author_id: ADMIN.email, author_name: ADMIN.display_name, author_type: 'human' },
    nowIso: '2026-06-01T12:00:00.000Z',
    operations: [
      {
        action: 'create',
        entity_type: 'person',
        entity_id: 'per_deceased',
        expected_parent_revision_id: null,
        summary: 'Seed deceased',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'per_deceased',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          is_living: false,
          birth_edtf: '1884-03-14',
          death_edtf: '1958-11-02',
        },
      },
      {
        action: 'create',
        entity_type: 'person',
        entity_id: 'per_living',
        expected_parent_revision_id: null,
        summary: 'Seed living',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'per_living',
          slug: 'zhang-wei',
          full_name: 'Zhang Wei',
          given_name: 'Zhang',
          surname: 'Wei',
          is_living: true,
          birth_edtf: '1994-07-19',
          death_edtf: '',
        },
      },
      {
        action: 'create',
        entity_type: 'event',
        entity_id: 'evt_deceased',
        expected_parent_revision_id: null,
        summary: 'Seed event',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'evt_deceased',
          title: 'Arrival in Boston',
          scope: 'personal',
          event_kind: 'residence_anchor',
          edtf_date: '1910',
          participants: [{ person_id: 'per_deceased', role: 'primary' }],
        },
      },
    ],
  });

  const repository = {
    ...ports.repository,
    ...(opts?.withoutBatchFetch ? { getEntitiesBatch: undefined } : {}),
    ...(opts?.withoutLinkedNarrativeMethod ? { listLinkedNarrativesForPerson: undefined } : {}),
    ...(opts?.withoutLoadByTypes ? { loadActiveEntitiesByTypes: undefined } : {}),
    ...(opts?.withoutSetOptOut ? { setUserResearchEmailOptOut: undefined } : {}),
  } as typeof ports.repository;

  const emailSender = {
    configured: true,
    sendMagicLink: async () => {},
    sendEmail: async (msg: TransactionalEmailMessage) => {
      sentEmails.push(msg);
      return { sent: true, messageId: `em_${sentEmails.length}` };
    },
  };

  const service = new DiscussionService({
    repository,
    discussionStore,
    emailSender,
    clock: ports.clock,
    siteConfig: opts?.siteConfig ?? SITE_CONFIG,
    sessionSecret: TEST_SECRET,
    mode: opts?.mode ?? 'private',
  });

  return { ports, repository, discussionStore, emailSender, sentEmails, service };
}

function makeRawRow(
  entityType: StoredEntityRow['entity_type'],
  entityId: string,
  data: Record<string, unknown>,
  overrides?: Partial<StoredEntityRow>
): StoredEntityRow {
  return {
    entity_type: entityType,
    entity_id: entityId,
    slug: overrides?.slug ?? null,
    data,
    current_revision_id: overrides?.current_revision_id ?? asRevisionId(2),
    has_primary_source: overrides?.has_primary_source ?? true,
    deleted_at: overrides?.deleted_at ?? null,
    updated_at: overrides?.updated_at ?? '2026-06-01T12:00:00.000Z',
  };
}

describe('DiscussionService uncovered branch behavior', () => {
  it('covers entity display metadata fallbacks, empty opening previews, and mixed queue status counts', async () => {
    const f = await seedBase({ withoutBatchFetch: true });

    const rawRows: Record<string, StoredEntityRow> = {
      'person:per_no_name': makeRawRow(
        'person',
        'per_no_name',
        { slug: 'fallback-slug', is_living: false, birth_edtf: '1850', death_edtf: '1920' },
        { slug: '' }
      ),
      'person:per_no_slug': makeRawRow(
        'person',
        'per_no_slug',
        {
          id: 'per_no_slug',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          is_living: false,
          birth_edtf: '1850',
          death_edtf: '1920',
        },
        { slug: '' }
      ),
      'place:plc_name_only': makeRawRow('place', 'plc_name_only', { name: 'Harbor Street' }),
      'place:plc_empty': makeRawRow('place', 'plc_empty', {
        person_id: 'per_deceased',
        person_ids: ['per_deceased', 42],
      }),
      'narrative:nar_empty': makeRawRow('narrative', 'nar_empty', {
        subject_person_id: 'per_no_slug',
        person_ids: ['per_no_name', '   ', 99],
        event_ids: ['evt_missing', 'evt_missing', 77],
      }),
      'narrative:nar_nonstring_ev': makeRawRow('narrative', 'nar_nonstring_ev', {
        title: 'Mixed Event Refs',
        subject_person_id: 'per_deceased',
        person_ids: ['per_deceased'],
        event_ids: [77, 'evt_deceased'],
      }),
      'narrative:nar_deleted': makeRawRow(
        'narrative',
        'nar_deleted',
        { title: 'Deleted Story', subject_person_id: 'per_deceased' },
        { deleted_at: '2026-06-05T00:00:00.000Z' }
      ),
      'event:evt_empty': makeRawRow('event', 'evt_empty', {
        id: 'evt_empty',
        title: '',
        scope: 'personal',
        event_kind: 'point_event',
        participants: [{ person_id: 'per_deceased', role: 'primary' }],
      }),
      'media:med_empty': makeRawRow('media', 'med_empty', {
        id: 'med_empty',
        kind: 'family_photo',
        person_id: 'per_deceased',
        file: 'photos/harbor.jpg',
        caption: '',
        event_id: 'evt_malformed',
      }),
      'event:evt_malformed': makeRawRow('event', 'evt_malformed', { broken: true }),
      'source:src_empty': makeRawRow('source', 'src_empty', {
        person_ids: [13, 'per_living'],
      }),
      'place:plc_living_ref': makeRawRow('place', 'plc_living_ref', {
        full_name: 'Oak Road',
        person_id: 'per_living',
      }),
      'person:per_flag_living': makeRawRow('person', 'per_flag_living', {
        full_name: 'Taylor Brown',
        is_living: true,
      }),
      'person:per_malformed': makeRawRow('person', 'per_malformed', { bad_schema: true }),
    };

    const origGetEntity = f.repository.getEntity.bind(f.repository);
    vi.spyOn(f.repository, 'getEntity').mockImplementation(
      async (type: Parameters<EntityReadStore['getEntity']>[0], id: string) => {
        const key = `${type}:${id}`;
        if (key in rawRows) {
          return rawRows[key] ?? null;
        }
        return origGetEntity(type, id);
      }
    );

    const threads: StoredDiscussionThreadWithComments[] = [
      makeThread({
        thread_id: 'thr_per_no_name',
        entity_type: 'person',
        entity_id: 'per_no_name',
        status: 'open',
        comments: [],
      }),
      makeThread({
        thread_id: 'thr_plc_name_only',
        entity_type: 'place',
        entity_id: 'plc_name_only',
        status: 'in_progress',
      }),
      makeThread({
        thread_id: 'thr_plc_empty',
        entity_type: 'place',
        entity_id: 'plc_empty',
        status: 'answered',
        linked_sources: [{ id: 'per_living', kind: 'person', title: 'Living' }],
      }),
      makeThread({
        thread_id: 'thr_nar_empty',
        entity_type: 'narrative',
        entity_id: 'nar_empty',
        status: 'resolved',
      }),
      makeThread({
        thread_id: 'thr_nar_nonstring_ev',
        entity_type: 'narrative',
        entity_id: 'nar_nonstring_ev',
        status: 'open',
      }),
      makeThread({
        thread_id: 'thr_nar_deleted',
        entity_type: 'narrative',
        entity_id: 'nar_deleted',
        status: 'open',
      }),
      makeThread({
        thread_id: 'thr_evt_empty',
        entity_type: 'event',
        entity_id: 'evt_empty',
        status: 'open',
      }),
      makeThread({
        thread_id: 'thr_med_empty',
        entity_type: 'media',
        entity_id: 'med_empty',
        status: 'open',
      }),
      makeThread({
        thread_id: 'thr_src_empty',
        entity_type: 'source',
        entity_id: 'src_empty',
        status: 'open',
      }),
      makeThread({
        thread_id: 'thr_plc_living_ref',
        entity_type: 'place',
        entity_id: 'plc_living_ref',
        status: 'open',
      }),
      makeThread({
        thread_id: 'thr_per_flag_living',
        entity_type: 'person',
        entity_id: 'per_flag_living',
        status: 'open',
      }),
      makeThread({
        thread_id: 'thr_per_malformed',
        entity_type: 'person',
        entity_id: 'per_malformed',
        status: 'open',
      }),
    ];

    vi.spyOn(f.discussionStore, 'listResearchRequests').mockResolvedValueOnce(threads);
    const result = await f.service.listResearchRequests({ principal: EDITOR });

    expect(result.counts).toEqual({ all: 12, open: 9, in_progress: 1, answered: 1 });
    const byId = new Map(result.items.map((item) => [item.thread_id, item]));
    expect(byId.get('thr_per_no_name')?.opening_comment_preview).toBe('');
    expect(byId.get('thr_per_no_name')?.entity_slug).toBe('per_no_name');
    expect(byId.get('thr_per_no_name')?.entity_title).toBe('Living relative');
    expect(byId.get('thr_per_no_name')?.is_living_linked).toBe(true);
    expect(byId.get('thr_plc_name_only')?.entity_title).toBe('Harbor Street');
    expect(byId.get('thr_plc_empty')?.entity_title).toBe('plc_empty');
    expect(byId.get('thr_plc_empty')?.is_living_linked).toBe(true);
    expect(byId.get('thr_nar_empty')?.entity_title).toBe('nar_empty');
    expect(byId.get('thr_evt_empty')?.entity_title).toBe('evt_empty');
    expect(byId.get('thr_med_empty')?.entity_title).toBe('med_empty');
    expect(byId.get('thr_med_empty')?.is_living_linked).toBe(true);
    expect(byId.get('thr_src_empty')?.entity_title).toBe('src_empty');
    expect(byId.get('thr_src_empty')?.is_living_linked).toBe(true);
    expect(byId.get('thr_plc_living_ref')?.is_living_linked).toBe(true);
    expect(byId.get('thr_per_flag_living')?.is_living_linked).toBe(true);
    expect(byId.get('thr_per_malformed')?.is_living_linked).toBe(true);

    // Empty queue returns immediately
    vi.spyOn(f.discussionStore, 'listResearchRequests').mockResolvedValueOnce([]);
    const emptyRes = await f.service.listResearchRequests({ principal: EDITOR });
    expect(emptyRes.items).toEqual([]);

    // Queue with only missing target entity (resolvedWave1 empty, narrativeDisplayPersonKeys empty)
    vi.spyOn(f.discussionStore, 'listResearchRequests').mockResolvedValueOnce([
      makeThread({
        thread_id: 'thr_missing_target',
        entity_type: 'source',
        entity_id: 'src_missing_nowhere',
      }),
    ]);
    const missingTargetRes = await f.service.listResearchRequests({ principal: EDITOR });
    expect(missingTargetRes.items[0]?.is_living_linked).toBe(true);
  });

  it('covers loadActiveSnapshot narrative fallback, duplicate thread filtering, living media filtering, and entity_revisions branches', async () => {
    const f = await seedBase({
      mode: 'private',
      withoutLinkedNarrativeMethod: true,
      withoutLoadByTypes: true,
    });

    await f.ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: ADMIN.email, author_name: ADMIN.display_name, author_type: 'human' },
      nowIso: '2026-06-02T12:00:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_linked',
          expected_parent_revision_id: null,
          summary: 'Linked narrative',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_linked',
            title: 'Harbor Tale',
            subject_person_id: 'per_other',
            person_ids: ['per_deceased'],
            body_md: 'Story body',
          },
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_deceased',
          expected_parent_revision_id: null,
          summary: 'Historical photo',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'med_deceased',
            kind: 'portrait',
            caption: 'Harbor Portrait',
            file: 'photos/sidney.jpg',
            person_id: 'per_deceased',
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_soft_deleted',
          expected_parent_revision_id: null,
          summary: 'Temp narrative',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_soft_deleted',
            title: 'Deleted Note',
            body_md: 'Old note',
          },
        },
      ],
    });

    const softDelRow = await f.ports.repository.getEntity('narrative', 'nar_soft_deleted');
    await f.ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: ADMIN.email, author_name: ADMIN.display_name, author_type: 'human' },
      nowIso: '2026-06-03T12:00:00.000Z',
      operations: [
        {
          action: 'delete',
          entity_type: 'narrative',
          entity_id: 'nar_soft_deleted',
          expected_parent_revision_id:
            softDelRow && !('edge' in softDelRow) ? softDelRow.current_revision_id : null,
          summary: 'Soft delete temp narrative',
          has_primary_source: true,
          before_json: null,
          after_json: null,
        },
      ],
    });

    const duplicateThread = makeThread({
      thread_id: 'thr_dup',
      entity_type: 'person',
      entity_id: 'per_deceased',
      anchor: {
        kind: 'text_quote',
        field: 'narrative.nar_linked.body',
        exact: 'Story',
        prefix: '',
        suffix: '',
        revision_id: 1,
      },
    });
    const livingMediaRefThread = makeThread({
      thread_id: 'thr_nar_missing_media',
      entity_type: 'narrative',
      entity_id: 'nar_linked',
      linked_sources: [{ id: 'med_does_not_exist', kind: 'media', title: 'Missing photo' }],
    });
    const validMediaRegionThread = makeThread({
      thread_id: 'thr_med_region',
      entity_type: 'person',
      entity_id: 'per_deceased',
      anchor: {
        kind: 'media_region',
        media_id: 'med_deceased',
        x: 0.1,
        y: 0.1,
        w: 0.2,
        h: 0.2,
        revision_id: 1,
      },
    });
    const timelineAnchorThread = makeThread({
      thread_id: 'thr_timeline_anchor',
      entity_type: 'person',
      entity_id: 'per_deceased',
      anchor: {
        kind: 'text_quote',
        field: 'timeline.evt_deceased.title',
        exact: 'Arrival',
        prefix: '',
        suffix: '',
        revision_id: 1,
      },
    });
    const deletedSubAnchorThread = makeThread({
      thread_id: 'thr_deleted_sub',
      entity_type: 'person',
      entity_id: 'per_deceased',
      anchor: {
        kind: 'text_quote',
        field: 'narrative.nar_soft_deleted.body',
        exact: 'Old',
        prefix: '',
        suffix: '',
        revision_id: 1,
      },
    });
    const missingSubAnchorThread = makeThread({
      thread_id: 'thr_missing_sub',
      entity_type: 'person',
      entity_id: 'per_deceased',
      anchor: {
        kind: 'text_quote',
        field: 'narrative.nar_nowhere.body',
        exact: 'None',
        prefix: '',
        suffix: '',
        revision_id: 1,
      },
    });

    vi.spyOn(f.discussionStore, 'listThreadsForEntity').mockResolvedValueOnce([
      duplicateThread,
      validMediaRegionThread,
      timelineAnchorThread,
      deletedSubAnchorThread,
      missingSubAnchorThread,
    ]);
    vi.spyOn(f.discussionStore, 'listThreadsForEntities').mockResolvedValueOnce([
      duplicateThread,
      livingMediaRefThread,
    ]);

    const res = await f.service.listEntityDiscussions({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER,
    });

    const ids = res.threads.map((t) => t.thread_id);
    expect(ids).toContain('thr_dup');
    expect(ids).toContain('thr_med_region');
    expect(ids).toContain('thr_timeline_anchor');
    expect(ids).not.toContain('thr_nar_missing_media');
    expect(res.entity_revisions?.['media.med_deceased']).toBeDefined();
    expect(res.entity_revisions?.['timeline.evt_deceased']).toBeDefined();
    expect(res.entity_revisions?.['narrative.nar_soft_deleted']).toBeUndefined();
    expect(res.entity_revisions?.['narrative.nar_nowhere']).toBeUndefined();

    // Public anonymous mode: linked living source skipped in wave1, empty resolvedWave1, and subRef living check
    const pub = await seedBase({ mode: 'public' });
    vi.spyOn(pub.discussionStore, 'listThreadsForEntity').mockResolvedValueOnce([
      makeThread({
        thread_id: 'thr_pub_missing_ref',
        entity_type: 'person',
        entity_id: 'per_deceased',
        linked_sources: [
          { id: 'per_living', kind: 'person', title: 'Living' },
          { id: 'src_missing', kind: 'source', title: 'Missing' },
        ],
      }),
    ]);
    const pubEmptyRes = await pub.service.listEntityDiscussions({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: ANON,
    });
    expect(pubEmptyRes.threads).toEqual([]);

    vi.spyOn(pub.discussionStore, 'listThreadsForEntity').mockResolvedValueOnce([
      makeThread({
        thread_id: 'thr_pub_event_anchor',
        entity_type: 'person',
        entity_id: 'per_deceased',
        anchor: {
          kind: 'text_quote',
          field: 'timeline.evt_deceased.title',
          exact: 'Arrival',
          prefix: '',
          suffix: '',
          revision_id: 1,
        },
      }),
    ]);
    const pubVisibleRes = await pub.service.listEntityDiscussions({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: ANON,
    });
    expect(pubVisibleRes.threads).toHaveLength(1);
    expect(pubVisibleRes.entity_revisions?.['timeline.evt_deceased']).toBeDefined();
  });

  it('covers non-not-found addReply error, concurrent deleteComment miss, and edge-row cache lookup', async () => {
    const f = await seedBase();

    vi.spyOn(f.discussionStore, 'insertComment').mockRejectedValueOnce(new Error('D1 write failed'));
    await expect(
      f.service.addReply({
        threadId: 'thr_x',
        input: { body_md: 'Reply text' },
        principal: VIEWER,
      })
    ).rejects.toThrow('D1 write failed');

    vi.spyOn(f.discussionStore, 'insertComment').mockRejectedValueOnce(
      new DiscussionThreadNotFoundError('thr_missing')
    );
    await expect(
      f.service.addReply({
        threadId: 'thr_missing',
        input: { body_md: 'Reply text' },
        principal: VIEWER,
      })
    ).rejects.toBeInstanceOf(KinloomHttpError);

    vi.spyOn(f.discussionStore, 'getCommentById').mockResolvedValueOnce({
      comment_id: 'cmt_race',
      thread_id: 'thr_race',
      author_id: VIEWER.email,
      author_key: 'u_alex',
      author_name: VIEWER.display_name,
      author_role: 'viewer',
      body_md: 'Race comment',
      is_resolution: false,
      created_at: '2026-06-10T10:00:00.000Z',
      edited_at: null,
      deleted_at: null,
    });
    vi.spyOn(f.discussionStore, 'softDeleteComment').mockResolvedValueOnce({
      deleted: false,
      threadDeleted: false,
    });
    await expect(f.service.deleteComment({ commentId: 'cmt_race', principal: VIEWER })).rejects.toMatchObject(
      { status: 404 }
    );

    // Edge record returned by getEntity treated as null in loadEntityRowIncludingDeleted
    vi.spyOn(f.repository, 'getEntity').mockResolvedValueOnce({
      edge: { from: 'per_deceased', to: 'per_living', relation: 'parent' },
    } as unknown as Awaited<ReturnType<EntityReadStore['getEntity']>>);
    const living = await f.service.isEntityLivingLinked({
      entityType: 'source',
      entityId: 'src_edge',
      rowCache: new Map(),
    });
    expect(living).toBe(true);
  });

  it('covers claim/complete concurrency races, terminal statuses, email claim fallback, and missing metadata fallbacks', async () => {
    const f = await seedBase({
      siteConfig: parseKinloomConfig({
        schemaVersion: 1,
        site: {
          title: 'Jones Family Archive',
          familyName: 'Jones',
          gedcomSourceName: 'JONES_NO_CANONICAL',
        },
      }),
    });

    // claimResearchRequest race: update returns null -> latest deleted (404), claimed by self (200), claimed by other (409), answered (409)
    const openThread = makeThread({
      thread_id: 'thr_claim_race',
      entity_type: 'person',
      entity_id: 'per_deceased',
      status: 'open',
    });
    vi.spyOn(f.discussionStore, 'claimResearchRequest').mockResolvedValue(null);

    vi.spyOn(f.discussionStore, 'getThreadById')
      .mockResolvedValueOnce(openThread)
      .mockResolvedValueOnce(null);
    await expect(
      f.service.claimResearchRequest({ threadId: 'thr_claim_race', principal: EDITOR })
    ).rejects.toMatchObject({ status: 404 });

    vi.spyOn(f.discussionStore, 'getThreadById')
      .mockResolvedValueOnce(openThread)
      .mockResolvedValueOnce({
        ...openThread,
        status: 'in_progress',
        claimed_by_email: EDITOR.email,
      });
    const selfClaimed = await f.service.claimResearchRequest({
      threadId: 'thr_claim_race',
      principal: EDITOR,
    });
    expect(selfClaimed.status).toBe('in_progress');

    vi.spyOn(f.discussionStore, 'getThreadById')
      .mockResolvedValueOnce(openThread)
      .mockResolvedValueOnce({
        ...openThread,
        status: 'in_progress',
        claimed_by_email: ADMIN.email,
      });
    await expect(
      f.service.claimResearchRequest({ threadId: 'thr_claim_race', principal: EDITOR })
    ).rejects.toMatchObject({ status: 409, code: 'ALREADY_CLAIMED' });

    vi.spyOn(f.discussionStore, 'getThreadById')
      .mockResolvedValueOnce(openThread)
      .mockResolvedValueOnce({ ...openThread, status: 'answered' });
    await expect(
      f.service.claimResearchRequest({ threadId: 'thr_claim_race', principal: EDITOR })
    ).rejects.toMatchObject({ status: 409, code: 'INVALID_STATUS_TRANSITION' });

    // completeResearchRequest on resolved / declined -> 409
    vi.spyOn(f.discussionStore, 'getThreadById').mockResolvedValueOnce({
      ...openThread,
      status: 'resolved',
    });
    await expect(
      f.service.completeResearchRequest({
        threadId: 'thr_claim_race',
        input: { resolution_summary: 'Done', linked_sources: [], send_email: false },
        principal: EDITOR,
        requestOrigin: ORIGIN,
      })
    ).rejects.toMatchObject({ status: 409, code: 'INVALID_STATUS_TRANSITION' });

    // completeResearchRequest race: save returns null -> latest deleted (404), non-answered (409), answered (proceeds)
    vi.spyOn(f.discussionStore, 'completeResearchRequest').mockResolvedValue(null);

    vi.spyOn(f.discussionStore, 'getThreadById')
      .mockResolvedValueOnce(openThread)
      .mockResolvedValueOnce(null);
    await expect(
      f.service.completeResearchRequest({
        threadId: 'thr_claim_race',
        input: { resolution_summary: 'Done', linked_sources: [], send_email: false },
        principal: EDITOR,
        requestOrigin: ORIGIN,
      })
    ).rejects.toMatchObject({ status: 404 });

    vi.spyOn(f.discussionStore, 'getThreadById')
      .mockResolvedValueOnce(openThread)
      .mockResolvedValueOnce({ ...openThread, status: 'declined' });
    await expect(
      f.service.completeResearchRequest({
        threadId: 'thr_claim_race',
        input: { resolution_summary: 'Done', linked_sources: [], send_email: false },
        principal: EDITOR,
        requestOrigin: ORIGIN,
      })
    ).rejects.toMatchObject({ status: 409, code: 'INVALID_STATUS_TRANSITION' });

    // claimCompletionEmailDispatch returns false and getThreadById returns null -> already_sending
    const answeredNoMeta: StoredDiscussionThreadWithComments = {
      ...openThread,
      status: 'answered',
      completed_at: null,
      resolution_summary: null,
      comments: [],
    };
    vi.spyOn(f.discussionStore, 'claimCompletionEmailDispatch').mockResolvedValueOnce(false);
    vi.spyOn(f.discussionStore, 'getThreadById')
      .mockResolvedValueOnce(answeredNoMeta)
      .mockResolvedValueOnce(null);
    const alreadySending = await f.service.completeResearchRequest({
      threadId: 'thr_claim_race',
      input: { resolution_summary: 'Fallback summary', linked_sources: [], send_email: true },
      principal: EDITOR,
      requestOrigin: ORIGIN,
    });
    expect(alreadySending.email_skipped_reason).toBe('already_sending');

    // claimCompletionEmailDispatch returns false and latest has completion_email_sent_at -> already_sent
    vi.spyOn(f.discussionStore, 'claimCompletionEmailDispatch').mockResolvedValueOnce(false);
    vi.spyOn(f.discussionStore, 'getThreadById')
      .mockResolvedValueOnce(answeredNoMeta)
      .mockResolvedValueOnce({
        ...answeredNoMeta,
        completion_email_sent_at: '2026-06-15T12:00:00.000Z',
      });
    const alreadySent = await f.service.completeResearchRequest({
      threadId: 'thr_claim_race',
      input: { resolution_summary: 'Fallback summary', linked_sources: [], send_email: true },
      principal: EDITOR,
      requestOrigin: ORIGIN,
    });
    expect(alreadySent.email_skipped_reason).toBe('already_sent');

    // Send succeeds without messageId and getThreadById returns null after recordCompletionEmailSent
    f.emailSender.sendEmail = async () => ({ sent: true }) as { sent: boolean; messageId: string };
    vi.spyOn(f.discussionStore, 'claimCompletionEmailDispatch').mockResolvedValueOnce(true);
    vi.spyOn(f.discussionStore, 'recordCompletionEmailSent').mockResolvedValueOnce(true);
    vi.spyOn(f.discussionStore, 'getThreadById')
      .mockResolvedValueOnce(answeredNoMeta)
      .mockResolvedValueOnce(null);
    const sentNoMsgId = await f.service.completeResearchRequest({
      threadId: 'thr_claim_race',
      input: { resolution_summary: 'Fallback summary', linked_sources: [], send_email: true },
      principal: EDITOR,
      requestOrigin: ORIGIN,
    });
    expect(sentNoMsgId.email_sent).toBe(true);
  });

  it('covers applyEmailOptOutToken and updateUserPreferences fallback without setUserResearchEmailOptOut', async () => {
    const f = await seedBase({ withoutSetOptOut: true });
    const upsertSpy = vi.spyOn(f.repository, 'upsertUser');

    const tokenExisting = await signDiscussionOptOutToken({
      email: VIEWER.email,
      canonicalOrigin: ORIGIN,
      issuedAtUnix: Math.floor(f.ports.clock.now().getTime() / 1000),
      sessionSecret: TEST_SECRET,
    });
    await f.service.applyEmailOptOutToken({ token: tokenExisting, requestOrigin: ORIGIN });
    expect((await f.repository.getUser(VIEWER.email))?.research_email_opt_out).toBe(true);

    const tokenMissing = await signDiscussionOptOutToken({
      email: 'ghost@example.com',
      canonicalOrigin: ORIGIN,
      issuedAtUnix: Math.floor(f.ports.clock.now().getTime() / 1000),
      sessionSecret: TEST_SECRET,
    });
    const callsBefore = upsertSpy.mock.calls.length;
    await f.service.applyEmailOptOutToken({ token: tokenMissing, requestOrigin: ORIGIN });
    expect(upsertSpy.mock.calls.length).toBe(callsBefore);

    await f.service.updateUserPreferences({ principal: VIEWER, researchEmailOptOut: false });
    expect((await f.repository.getUser(VIEWER.email))?.research_email_opt_out).toBe(false);

    const missingPrincipal: CallerPrincipal = {
      kind: 'user',
      email: 'ghost@example.com',
      display_name: 'Ghost User',
      role: 'viewer',
    };
    const callsBeforeMissing = upsertSpy.mock.calls.length;
    await f.service.updateUserPreferences({
      principal: missingPrincipal,
      researchEmailOptOut: true,
    });
    expect(upsertSpy.mock.calls.length).toBe(callsBeforeMissing);
  });
});
