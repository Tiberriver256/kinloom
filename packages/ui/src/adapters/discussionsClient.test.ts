import type { DiscussionThread, Person, Place, ResearchQueueItem } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { extractArchivalMarkdownPlainText } from '../components/markdown/archivalMarkdownParser.js';
import {
  buildDiscussionEntityHref,
  buildDiscussionUrlSearch,
  clampSelectionPopoverPosition,
  computeTextQuoteRevisionBadge,
  computeThreadRevisionBadge,
  extractSnapshotFieldText,
  formatDiscussionAuthorRoleLabel,
  formatDiscussionStatusLabel,
  formatDiscussionTimestamp,
  formatUserRoleShortLabel,
  parseDiscussionUrlParams,
  resolveDiscussionPermissions,
  summarizeDiscussionCounts,
} from '../lib/discussionModel.js';
import { createHttpDiscussionsClient, createUnavailableDiscussionsClient } from './discussionsClient.js';
import { ApiClientError } from './httpWiki/httpClient.js';

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

const SAMPLE_THREAD: DiscussionThread = {
  thread_id: 'thr_alder_1',
  entity_type: 'person',
  entity_id: 'per_clara',
  revision_id: 4,
  anchor_kind: 'text_quote',
  anchor: {
    kind: 'text_quote',
    field: 'narrative.nar_bio',
    exact: 'taught music in Cedar Falls',
    prefix: 'Clara Alder ',
    suffix: ' until 1912.',
    revision_id: 4,
  },
  thread_kind: 'research_request',
  status: 'open',
  author_key: 'usr_1234567890abcdef12345678',
  author_name: 'Thomas Alder',
  notify_on_complete: true,
  claimed_by_name: null,
  resolution_summary: null,
  linked_sources: [],
  completion_email_sent_at: null,
  created_at: '2026-06-15T12:00:00Z',
  updated_at: '2026-06-15T12:00:00Z',
  completed_at: null,
  comments: [
    {
      comment_id: 'cmt_1',
      thread_id: 'thr_alder_1',
      author_key: 'usr_1234567890abcdef12345678',
      author_name: 'Thomas Alder',
      author_role: 'viewer',
      body_md: 'Do we have the 1910 school directory listing Clara?',
      is_resolution: false,
      created_at: '2026-06-15T12:00:00Z',
      edited_at: null,
      deleted_at: null,
    },
  ],
};

const SAMPLE_QUEUE_ITEM: ResearchQueueItem = {
  ...SAMPLE_THREAD,
  entity_title: 'Clara Alder',
  entity_slug: 'clara-alder',
  is_living_linked: false,
  opening_comment_preview: 'Do we have the 1910 school directory listing Clara?',
  reply_count: 0,
};

describe('createHttpDiscussionsClient & createUnavailableDiscussionsClient', () => {
  it('validates and round-trips all discussion, revision snapshot, queue, and preferences endpoints', async () => {
    const calls: Array<{ url: string; method: string; body: string | null }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : null });

      if (url === '/api/discussions/person/per_clara' && method === 'GET') {
        return jsonRes({
          entity_type: 'person',
          entity_id: 'per_clara',
          current_revision_id: 7,
          threads: [SAMPLE_THREAD],
        });
      }
      if (url === '/api/discussions/person/per_clara/threads' && method === 'POST') {
        return jsonRes({ thread: SAMPLE_THREAD }, 201);
      }
      if (url === '/api/discussions/threads/thr_alder_1/replies' && method === 'POST') {
        return jsonRes({ comment: SAMPLE_THREAD.comments[0] }, 201);
      }
      if (url === '/api/discussions/comments/cmt_1' && method === 'DELETE') {
        return jsonRes({ deleted: true, thread_deleted: false });
      }
      if (url === '/api/revisions/4' && method === 'GET') {
        return jsonRes({
          revision_id: 4,
          entity_type: 'person',
          entity_id: 'per_clara',
          created_at: '2026-05-01T10:00:00Z',
          summary: 'Added Cedar Falls teaching note',
          data: { biography: 'Clara Alder taught music in Cedar Falls until 1912.' },
        });
      }
      if (url === '/api/research-requests/counts' && method === 'GET') {
        return jsonRes({
          counts: { all: 1, open: 1, in_progress: 0, answered: 0 },
        });
      }
      if (url === '/api/research-requests' && method === 'GET') {
        return jsonRes({
          items: [SAMPLE_QUEUE_ITEM],
          counts: { all: 1, open: 1, in_progress: 0, answered: 0 },
        });
      }
      if (url === '/api/research-requests?status=open' && method === 'GET') {
        return jsonRes({
          items: [SAMPLE_QUEUE_ITEM],
          counts: { all: 1, open: 1, in_progress: 0, answered: 0 },
        });
      }
      if (url === '/api/research-requests/thr_alder_1/claim' && method === 'POST') {
        return jsonRes({
          thread: { ...SAMPLE_THREAD, status: 'in_progress', claimed_by_name: 'Archive Steward' },
        });
      }
      if (url === '/api/research-requests/thr_alder_1/complete' && method === 'POST') {
        return jsonRes({
          thread: {
            ...SAMPLE_THREAD,
            status: 'answered',
            resolution_summary: 'Verified in 1910 Cedar Falls directory.',
          },
          email_sent: true,
        });
      }
      if (url === '/api/discussions/preferences' && method === 'GET') {
        return jsonRes({ research_email_opt_out: false });
      }
      if (url === '/api/discussions/preferences' && method === 'POST') {
        return jsonRes({ research_email_opt_out: true });
      }
      return jsonRes({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404);
    };

    const client = createHttpDiscussionsClient({ fetchImpl });
    expect(client.isAvailable).toBe(true);

    const listed = await client.listDiscussions('person', 'per_clara');
    expect(listed?.current_revision_id).toBe(7);
    expect(listed?.threads).toHaveLength(1);

    const created = await client.createThread('person', 'per_clara', {
      anchor: SAMPLE_THREAD.anchor,
      thread_kind: 'research_request',
      body_md: 'Do we have the 1910 school directory listing Clara?',
      notify_on_complete: true,
    });
    expect(created.thread.thread_id).toBe('thr_alder_1');

    const reply = await client.addReply('thr_alder_1', { body_md: 'Checking the county archive now.' });
    expect(reply.comment.comment_id).toBe('cmt_1');

    const deleted = await client.deleteComment('cmt_1');
    expect(deleted).toEqual({ deleted: true, thread_deleted: false });

    const snap = await client.getRevisionSnapshot(4);
    expect(snap.revision_id).toBe(4);
    expect(snap.summary).toBe('Added Cedar Falls teaching note');

    const queueCounts = await client.getResearchRequestCounts();
    expect(queueCounts?.counts).toEqual({ all: 1, open: 1, in_progress: 0, answered: 0 });

    const allQueue = await client.listResearchRequests();
    expect(allQueue?.counts.open).toBe(1);

    const openQueue = await client.listResearchRequests('open');
    expect(openQueue?.items[0]?.entity_slug).toBe('clara-alder');

    const claimed = await client.claimResearchRequest('thr_alder_1');
    expect(claimed.thread.status).toBe('in_progress');

    const completed = await client.completeResearchRequest('thr_alder_1', {
      resolution_summary: 'Verified in 1910 Cedar Falls directory.',
      linked_sources: [{ id: 'src_1910_dir', title: '1910 Cedar Falls Directory', kind: 'source' }],
      send_email: true,
    });
    expect(completed.email_sent).toBe(true);
    expect(completed.thread.status).toBe('answered');

    const prefs = await client.getPreferences();
    expect(prefs).toEqual({
      research_email_opt_out: false,
      discussion_reply_email_opt_out: false,
      research_request_alert_opt_out: false,
    });

    const updatedPrefs = await client.setPreferences({ research_email_opt_out: true });
    expect(updatedPrefs).toEqual({
      research_email_opt_out: true,
      discussion_reply_email_opt_out: false,
      research_request_alert_opt_out: false,
    });

    expect(calls.length).toBe(12);
  });

  it('returns null on 404 for read probes and propagates non-404 API errors', async () => {
    const fetch404: typeof fetch = async () =>
      jsonRes({ error: { code: 'NOT_FOUND', message: 'Not enabled' } }, 404);
    const client404 = createHttpDiscussionsClient({ fetchImpl: fetch404 });

    expect(await client404.listDiscussions('person', 'per_clara')).toBeNull();
    expect(await client404.getResearchRequestCounts()).toBeNull();
    expect(await client404.listResearchRequests('open')).toBeNull();
    expect(await client404.getPreferences()).toBeNull();

    const fetch500: typeof fetch = async () =>
      jsonRes({ error: { code: 'INTERNAL_ERROR', message: 'Database unavailable' } }, 500);
    const client500 = createHttpDiscussionsClient({ fetchImpl: fetch500 });

    await expect(client500.listDiscussions('person', 'per_clara')).rejects.toBeInstanceOf(ApiClientError);
    await expect(client500.getResearchRequestCounts()).rejects.toBeInstanceOf(ApiClientError);
    await expect(client500.listResearchRequests()).rejects.toBeInstanceOf(ApiClientError);
    await expect(client500.getPreferences()).rejects.toBeInstanceOf(ApiClientError);
  });

  it('never calls fetch when using createUnavailableDiscussionsClient (static demo safety)', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const unavailable = createUnavailableDiscussionsClient();
    expect(unavailable.isAvailable).toBe(false);

    expect(await unavailable.listDiscussions('person', 'per_clara')).toBeNull();
    expect(await unavailable.getResearchRequestCounts()).toBeNull();
    expect(await unavailable.listResearchRequests()).toBeNull();
    expect(await unavailable.getPreferences()).toBeNull();
    await expect(
      unavailable.createThread('person', 'per_clara', {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'comment',
        body_md: 'Test',
        notify_on_complete: false,
      })
    ).rejects.toMatchObject({ code: 'DISCUSSIONS_UNAVAILABLE' });
    await expect(unavailable.addReply('thr_1', { body_md: 'Hi' })).rejects.toMatchObject({
      code: 'DISCUSSIONS_UNAVAILABLE',
    });
    await expect(unavailable.deleteComment('cmt_1')).rejects.toMatchObject({
      code: 'DISCUSSIONS_UNAVAILABLE',
    });
    await expect(unavailable.getRevisionSnapshot(1)).rejects.toMatchObject({
      code: 'DISCUSSIONS_UNAVAILABLE',
    });
    await expect(unavailable.claimResearchRequest('thr_1')).rejects.toMatchObject({
      code: 'DISCUSSIONS_UNAVAILABLE',
    });
    await expect(
      unavailable.completeResearchRequest('thr_1', {
        resolution_summary: 'Done',
        linked_sources: [],
        send_email: false,
      })
    ).rejects.toMatchObject({ code: 'DISCUSSIONS_UNAVAILABLE' });
    await expect(unavailable.setPreferences({ research_email_opt_out: true })).rejects.toMatchObject({
      code: 'DISCUSSIONS_UNAVAILABLE',
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe('discussionModel pure helpers & markdown plain-text projection', () => {
  it('parses and updates URL search params while preserving unrelated parameters', () => {
    expect(parseDiscussionUrlParams('')).toEqual({ isDiscussionMode: false, threadId: null });
    expect(parseDiscussionUrlParams('?discussion=1&event=ev_1')).toEqual({
      isDiscussionMode: true,
      threadId: null,
    });
    expect(parseDiscussionUrlParams('?thread=thr_99')).toEqual({
      isDiscussionMode: true,
      threadId: 'thr_99',
    });

    expect(
      buildDiscussionUrlSearch('?event=ev_1&from=thomas', { isDiscussionMode: true, threadId: 'thr_1' })
    ).toBe('?event=ev_1&from=thomas&discussion=1&thread=thr_1');
    expect(
      buildDiscussionUrlSearch('?event=ev_1&discussion=1&thread=thr_1', {
        isDiscussionMode: true,
        threadId: null,
      })
    ).toBe('?event=ev_1&discussion=1');
    expect(
      buildDiscussionUrlSearch('?event=ev_1&discussion=1&thread=thr_1', { isDiscussionMode: false })
    ).toBe('?event=ev_1');
    expect(buildDiscussionUrlSearch('?discussion=1', { isDiscussionMode: false })).toBe('');
  });

  it('resolves role permissions, revision badges, labels, counts, and deep links', () => {
    expect(resolveDiscussionPermissions(null, false).canView).toBe(false);
    expect(
      resolveDiscussionPermissions({ authenticated: false, principal_kind: 'invite_viewer' }, true)
    ).toMatchObject({ canView: true, canContribute: false, isGuestPass: true, canManageResearch: false });
    expect(
      resolveDiscussionPermissions(
        { authenticated: true, principal_kind: 'user', role: 'viewer', displayName: 'Thomas Alder' },
        true
      )
    ).toMatchObject({ canContribute: true, canManageResearch: false, isAdmin: false });
    expect(
      resolveDiscussionPermissions(
        { authenticated: true, principal_kind: 'user', role: 'editor', displayName: 'Clara Alder' },
        true
      )
    ).toMatchObject({ canContribute: true, canManageResearch: true, isAdmin: false });
    expect(
      resolveDiscussionPermissions(
        { authenticated: true, principal_kind: 'user', role: 'admin', email: 'steward@example.org' },
        true
      )
    ).toMatchObject({ isAdmin: true, canManageResearch: true, currentUserName: 'steward@example.org' });

    expect(computeThreadRevisionBadge(true, 5, 5)).toEqual({ kind: 'current', label: 'Rev #5' });
    expect(computeThreadRevisionBadge(true, 4, 7)).toEqual({
      kind: 'reanchored',
      label: 'Anchored · added on Rev #4',
    });
    expect(computeThreadRevisionBadge(false, 4, 7)).toEqual({
      kind: 'outdated',
      label: 'Outdated · from Rev #4',
    });
    expect(
      computeTextQuoteRevisionBadge(
        { status: 'outdated', originRevisionId: 2, exact: 'old', prefix: '', suffix: '' },
        5
      ).kind
    ).toBe('outdated');

    expect(formatDiscussionAuthorRoleLabel('admin')).toBe('Steward');
    expect(formatDiscussionAuthorRoleLabel('editor')).toBe('Researcher');
    expect(formatDiscussionAuthorRoleLabel('viewer')).toBe('Family');
    expect(formatUserRoleShortLabel('admin')).toBe('Admin');
    expect(formatUserRoleShortLabel('editor')).toBe('Editor');
    expect(formatUserRoleShortLabel('viewer')).toBe('Viewer');

    expect(formatDiscussionStatusLabel('open')).toBe('Open');
    expect(formatDiscussionStatusLabel('in_progress')).toBe('In Progress');
    expect(formatDiscussionStatusLabel('answered')).toBe('Answered');
    expect(formatDiscussionStatusLabel('resolved')).toBe('Resolved');
    expect(formatDiscussionStatusLabel('declined')).toBe('Declined');

    const emptyCounts = summarizeDiscussionCounts([]);
    expect(emptyCounts).toEqual({
      totalThreads: 0,
      commentCount: 0,
      openResearchCount: 0,
      answeredResearchCount: 0,
    });
    const mixedCounts = summarizeDiscussionCounts([
      SAMPLE_THREAD,
      { ...SAMPLE_THREAD, thread_id: 'thr_2', thread_kind: 'comment' },
      { ...SAMPLE_THREAD, thread_id: 'thr_3', status: 'answered' },
    ]);
    expect(mixedCounts).toEqual({
      totalThreads: 3,
      commentCount: 1,
      openResearchCount: 1,
      answeredResearchCount: 1,
    });
    expect(summarizeDiscussionCounts([{ ...SAMPLE_THREAD, status: 'answered' }])).toEqual({
      totalThreads: 1,
      commentCount: 0,
      openResearchCount: 0,
      answeredResearchCount: 1,
    });

    expect(
      buildDiscussionEntityHref({
        entity_type: 'person',
        entity_slug: 'clara-alder',
        entity_id: 'per_clara',
        thread_id: 'thr_1',
      })
    ).toBe('/person/clara-alder?discussion=1&thread=thr_1');
    expect(
      buildDiscussionEntityHref({
        entity_type: 'place',
        entity_slug: 'cedar-falls',
        entity_id: 'plc_1',
        thread_id: 'thr_2',
      })
    ).toBe('/place/cedar-falls?discussion=1&thread=thr_2');
    expect(
      buildDiscussionEntityHref({
        entity_type: 'event',
        entity_slug: 'ev_1',
        entity_id: 'ev_1',
        thread_id: 'thr_3',
      })
    ).toBe('/time?discussion=1&thread=thr_3');
    expect(
      buildDiscussionEntityHref({
        entity_type: 'source',
        entity_slug: 'src_1',
        entity_id: 'src_1',
        thread_id: 'thr_4',
      })
    ).toBe('/evidence?discussion=1&thread=thr_4');
    expect(
      buildDiscussionEntityHref({
        entity_type: 'media',
        entity_slug: 'med_1',
        entity_id: 'med_1',
        thread_id: 'thr_5',
      })
    ).toBe('/evidence?discussion=1&thread=thr_5');
    expect(
      buildDiscussionEntityHref({
        entity_type: 'narrative',
        entity_slug: 'clara-alder',
        entity_id: 'nar_1',
        thread_id: 'thr_6',
      })
    ).toBe('/person/clara-alder?discussion=1&thread=thr_6');
    expect(
      buildDiscussionEntityHref({
        entity_type: 'narrative',
        entity_slug: 'per_living',
        entity_id: 'nar_living',
        thread_id: 'thr_7',
      })
    ).toBe('/person/per_living?discussion=1&thread=thr_7');
    expect(
      buildDiscussionEntityHref({
        entity_type: 'narrative',
        entity_slug: 'nar_unlinked',
        entity_id: 'nar_unlinked',
        thread_id: 'thr_8',
      })
    ).toBe('/?discussion=1&thread=thr_8');
    expect(
      buildDiscussionEntityHref({
        entity_type: 'narrative',
        entity_slug: '   ',
        entity_id: 'nar_unlinked',
        thread_id: 'thr_9',
      })
    ).toBe('/?discussion=1&thread=thr_9');
  });

  it('clamps selection popover coordinates, extracts revision snapshot text, and projects Markdown plain text', () => {
    expect(
      clampSelectionPopoverPosition(
        { left: 200, top: 120, width: 100, height: 20 },
        { width: 800, height: 600 },
        { width: 260, height: 48 }
      )
    ).toEqual({ left: 120, top: 64, placement: 'above' });

    expect(
      clampSelectionPopoverPosition(
        { left: 2, top: 4, width: 40, height: 20 },
        { width: 390, height: 600 },
        { width: 260, height: 48 }
      )
    ).toEqual({ left: 10, top: 32, placement: 'below' });

    expect(extractSnapshotFieldText({ biography: 'Original bio' }, 'biography')).toBe('Original bio');
    expect(extractSnapshotFieldText({ body_md: 'Original narrative body' }, 'narrative.nar_1')).toBe(
      'Original narrative body'
    );
    expect(extractSnapshotFieldText({ summary: 'Event note' }, 'timeline.ev_1')).toBe('Event note');
    expect(extractSnapshotFieldText({ custom_note: 'Custom text' }, 'other')).toBe(
      'custom_note: Custom text'
    );
    expect(extractSnapshotFieldText({}, 'other', 'Fallback quote')).toBe('Fallback quote');

    expect(formatDiscussionTimestamp('2026-06-15T12:00:00Z')).toContain('2026');
    expect(formatDiscussionTimestamp('not-a-date')).toBe('not-a-date');

    const people = new Map<string, Person>([
      [
        'per_thomas',
        {
          id: 'per_thomas',
          slug: 'thomas-alder',
          full_name: 'Thomas Alder',
          given_name: 'Thomas',
          surname: 'Alder',
          alt_names: [],
          sex: 'M',
          birth_edtf: '1880',
          death_edtf: '1950',
          birth_year: 1880,
          death_year: 1950,
          is_living: false,
          lineage_group: 'ancestor',
          branch: 'alder',
          has_primary_source: true,
          portrait_url: null,
          thumb_url: null,
          primary_place_id: null,
          event_count: 1,
        },
      ],
      [
        'per_living',
        {
          id: 'per_living',
          slug: 'living-person',
          full_name: 'Living',
          given_name: 'Living',
          surname: '',
          alt_names: [],
          sex: 'U',
          birth_edtf: '',
          death_edtf: '',
          birth_year: null,
          death_year: null,
          is_living: true,
          lineage_group: 'descendant',
          branch: 'alder',
          has_primary_source: false,
          portrait_url: null,
          thumb_url: null,
          primary_place_id: null,
          event_count: 1,
        },
      ],
    ]);
    const places = new Map<string, Place>([
      [
        'plc_cedar',
        {
          id: 'plc_cedar',
          slug: 'cedar-falls',
          name: 'Cedar Falls',
          full_name: 'Cedar Falls, Iowa',
          place_type: 'town',
          lat: 42.5,
          lng: -92.4,
          parent_id: null,
        },
      ],
    ]);

    const md = [
      '## Early Life',
      'Clara taught **music** in [[place:plc_cedar]] with [[person:per_thomas]] and [[person:per_living]][^src_1].',
      '> Quoted *memoir* `line` with [link](https://archive.example.com).',
      '- First item with [[person:per_missing|Aunt Clara]]',
      '- Second item with [[place:plc_missing]]',
    ].join('\n\n');

    expect(extractArchivalMarkdownPlainText(md, { peopleById: people, placesById: places })).toBe(
      [
        'Early Life',
        'Clara taught music in Cedar Falls with Thomas Alder and Living.',
        'Quoted memoir line with link.',
        'First item with Aunt Clara',
        'Second item with plc_missing',
      ].join('\n')
    );
  });

  it('forwards AbortSignal options across all HTTP methods and handles 404 vs 500 cleanly', async () => {
    const controller = new AbortController();
    const seenSignals: Array<AbortSignal | null | undefined> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seenSignals.push(init?.signal);
      const url = String(input);
      if (url.includes('/api/research-requests/counts')) {
        return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Missing' } }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/api/research-requests?status=open')) {
        return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Missing' } }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/api/discussions/preferences') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Missing' } }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/api/discussions/person/per_fail')) {
        return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'Boom' } }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/api/discussions/threads/thr_1/replies')) {
        return jsonRes({ comment: SAMPLE_THREAD.comments[0] }, 201);
      }
      if (url.includes('/api/discussions/comments/cmt_1')) {
        return jsonRes({ deleted: true, thread_deleted: false });
      }
      if (url.includes('/api/revisions/4')) {
        return jsonRes({
          revision_id: 4,
          entity_type: 'person',
          entity_id: 'per_clara',
          created_at: '2026-06-01T00:00:00Z',
          summary: 'Edit',
          data: { body_md: 'Snapshot' },
        });
      }
      if (url.includes('/api/research-requests/thr_1/claim')) {
        return jsonRes({ thread: SAMPLE_THREAD });
      }
      if (url.includes('/api/research-requests/thr_1/complete')) {
        return jsonRes({ thread: SAMPLE_THREAD, email_sent: false, email_skipped_reason: 'opted_out' });
      }
      if (url.includes('/api/discussions/preferences') && init?.method === 'POST') {
        return jsonRes({ research_email_opt_out: false });
      }
      if (url.includes('/api/discussions/person/per_clara/threads')) {
        return jsonRes({ thread: SAMPLE_THREAD }, 201);
      }
      return jsonRes({
        entity_type: 'person',
        entity_id: 'per_clara',
        current_revision_id: 4,
        threads: [],
      });
    });

    const client = createHttpDiscussionsClient({ fetchImpl: fetchMock as typeof fetch });
    await client.listDiscussions('person', 'per_clara', { signal: controller.signal });
    await client.createThread(
      'person',
      'per_clara',
      {
        anchor: { kind: 'whole_entity', revision_id: 4 },
        thread_kind: 'comment',
        body_md: 'Note',
        notify_on_complete: false,
      },
      { signal: controller.signal }
    );
    await client.addReply('thr_1', { body_md: 'Reply' }, { signal: controller.signal });
    await client.deleteComment('cmt_1', { signal: controller.signal });
    await client.getRevisionSnapshot(4, { signal: controller.signal });
    expect(await client.getResearchRequestCounts({ signal: controller.signal })).toBeNull();
    expect(await client.listResearchRequests('open', { signal: controller.signal })).toBeNull();
    await client.claimResearchRequest('thr_1', { signal: controller.signal });
    await client.completeResearchRequest(
      'thr_1',
      { resolution_summary: 'Done', linked_sources: [], send_email: false },
      { signal: controller.signal }
    );
    expect(await client.getPreferences({ signal: controller.signal })).toBeNull();
    await client.setPreferences({ research_email_opt_out: false }, { signal: controller.signal });
    await expect(client.listDiscussions('person', 'per_fail')).rejects.toBeInstanceOf(ApiClientError);

    expect(seenSignals.filter((s) => s === controller.signal).length).toBeGreaterThanOrEqual(10);
  });
});
