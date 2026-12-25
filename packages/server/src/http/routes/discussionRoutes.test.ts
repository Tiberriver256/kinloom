import { type DiscussionThread, parseKinloomConfig, type UserRole } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import {
  canCommentOnRecipe,
  canCreateOrEditRecipe,
  canStarRecipe,
  computeRecipePermissions,
  DEFAULT_RECIPES_RUNTIME_SETTINGS,
} from '../../plugins/recipes/serverPlugin.js';
import { principalToRevisionAuthor } from '../authMiddleware.js';
import { createKinloomServer } from '../router.js';
import { DEV_SESSION_COOKIE_NAME, PROD_SESSION_COOKIE_NAME, signSessionToken } from '../session.js';

const SESSION_SECRET = 'test-discussion-routes-secret-0123456789abcdef';
const ORIGIN = 'https://archive.example.com';

const SITE_CONFIG = parseKinloomConfig({
  schemaVersion: 1,
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_ARCHIVE',
    description: 'Synthetic archive for HTTP route tests.',
  },
  brand: { canonicalUrl: ORIGIN },
  privacy: { livingCutoffYears: 110, stripLivingPortraits: true, referenceYear: 2026 },
});

async function setupServer(mode: 'private' | 'public' = 'private') {
  const ports = createInMemoryServerPorts(SITE_CONFIG, { initialIso: '2026-06-15T12:00:00.000Z' });
  const server = createKinloomServer({
    siteConfig: SITE_CONFIG,
    ports,
    sessionSecret: SESSION_SECRET,
    mode,
  });

  await ports.repository.upsertUser({
    email: 'steward@example.org',
    display_name: 'Alex Steward',
    role: 'admin',
    added_by: 'bootstrap',
    added_at: '2026-01-01T00:00:00.000Z',
    last_login_at: '2026-06-01T00:00:00.000Z',
  });
  await ports.repository.upsertUser({
    email: 'thomas@example.com',
    display_name: 'Thomas Alder',
    role: 'editor',
    added_by: 'steward@example.org',
    added_at: '2026-01-02T00:00:00.000Z',
    last_login_at: '2026-06-02T00:00:00.000Z',
  });
  await ports.repository.upsertUser({
    email: 'clara@example.com',
    display_name: 'Clara Alder',
    role: 'viewer',
    added_by: 'steward@example.org',
    added_at: '2026-01-03T00:00:00.000Z',
    last_login_at: '2026-06-03T00:00:00.000Z',
  });
  await ports.repository.createInvite({
    token: 'inv_alder_view',
    label: 'Family View Link',
    created_by: 'steward@example.org',
    created_at: '2026-01-01T00:00:00.000Z',
    expires_at: null,
    revoked_at: null,
    uses: 0,
    last_used_at: null,
  });

  const seeded = await ports.repository.commitAtomicMutations({
    batch_id: null,
    author: { author_id: 'steward@example.org', author_name: 'Alex Steward', author_type: 'human' },
    nowIso: '2026-06-01T12:00:00.000Z',
    operations: [
      {
        action: 'create',
        entity_type: 'person',
        entity_id: 'per_arthur',
        expected_parent_revision_id: null,
        summary: 'Create Arthur Alder',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'per_arthur',
          slug: 'arthur-alder',
          full_name: 'Arthur Alder',
          given_name: 'Arthur',
          surname: 'Alder',
          is_living: false,
          birth_edtf: '1884-03-14',
          death_edtf: '1958-11-02',
        },
      },
      {
        action: 'create',
        entity_type: 'person',
        entity_id: 'per_maya',
        expected_parent_revision_id: null,
        summary: 'Create Maya Alder',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'per_maya',
          slug: 'maya-alder',
          full_name: 'Maya Alder',
          given_name: 'Maya',
          surname: 'Alder',
          is_living: true,
          birth_edtf: '1994-07-19',
          death_edtf: '',
          portrait_url: '/media/maya-portrait.jpg',
        },
      },
      {
        action: 'create',
        entity_type: 'media',
        entity_id: 'med_mill',
        expected_parent_revision_id: null,
        summary: 'Create mill photo',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'med_mill',
          kind: 'family_photo',
          person_ids: ['per_arthur'],
          file: '/media/mill.jpg',
          caption: 'Cedar Creek Mill 1908',
        },
      },
      {
        action: 'create',
        entity_type: 'media',
        entity_id: 'med_maya',
        expected_parent_revision_id: null,
        summary: 'Create living media',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'med_maya',
          kind: 'family_photo',
          person_ids: ['per_maya'],
          file: '/media/maya.jpg',
          caption: 'Private living photo',
        },
      },
    ],
  });

  if (seeded.kind !== 'committed') {
    throw new Error('Failed to seed entities');
  }

  const cookieForUser = async (email: string, displayName: string, role: UserRole): Promise<string> => {
    const token = await signSessionToken({
      secret: SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 3600,
      payload: { kind: 'user', email, display_name: displayName, role },
    });
    return `${PROD_SESSION_COOKIE_NAME}=${token}; ${DEV_SESSION_COOKIE_NAME}=${token}`;
  };

  const cookieForInvite = async (): Promise<string> => {
    const token = await signSessionToken({
      secret: SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 3600,
      payload: { kind: 'invite_viewer', invite_token: 'inv_alder_view', label: 'Family View Link' },
    });
    return `${PROD_SESSION_COOKIE_NAME}=${token}; ${DEV_SESSION_COOKIE_NAME}=${token}`;
  };

  return {
    ports,
    server,
    seededRevisions: seeded.revisions,
    adminCookie: await cookieForUser('steward@example.org', 'Alex Steward', 'admin'),
    editorCookie: await cookieForUser('thomas@example.com', 'Thomas Alder', 'editor'),
    viewerCookie: await cookieForUser('clara@example.com', 'Clara Alder', 'viewer'),
    inviteCookie: await cookieForInvite(),
  };
}

function authedRequest(
  path: string,
  options: {
    method?: string;
    cookie?: string;
    body?: unknown;
    origin?: string | null;
    accept?: string;
  } = {}
): Request {
  const method = options.method ?? 'GET';
  const headers = new Headers();
  if (options.cookie) {
    headers.set('cookie', options.cookie);
  }
  if (options.origin !== null && method !== 'GET' && method !== 'HEAD') {
    headers.set('origin', options.origin ?? ORIGIN);
  }
  if (options.accept) {
    headers.set('accept', options.accept);
  }
  let body: string | undefined;
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(options.body);
  }
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body } : {}),
  });
}

describe('Discussion Mode & Viewer Role HTTP Routes', () => {
  it('runs the full thread, reply, soft-delete, researcher queue, completion email, and opt-out lifecycle', async () => {
    const { server, ports, adminCookie, editorCookie, viewerCookie, inviteCookie } = await setupServer();

    // 1. Viewer creates a text_quote research request
    const createRes = await server.fetch(
      authedRequest('/api/discussions/person/per_arthur/threads', {
        method: 'POST',
        cookie: viewerCookie,
        body: {
          anchor: {
            kind: 'text_quote',
            field: 'biography',
            exact: '1884-03-14',
            prefix: 'Born ',
            suffix: ' in Oregon',
            revision_id: 1,
          },
          thread_kind: 'research_request',
          body_md: 'Does the 1900 Census agree with March 1884?',
          notify_on_complete: true,
        },
      })
    );
    expect(createRes.status).toBe(201);
    const createdBody = (await createRes.json()) as { thread: DiscussionThread };
    const threadId = createdBody.thread.thread_id;
    expect(createdBody.thread.thread_kind).toBe('research_request');
    expect(createdBody.thread.status).toBe('open');
    expect(JSON.stringify(createdBody)).not.toContain('clara@example.com');
    expect(JSON.stringify(createdBody)).not.toContain('author_id');

    // 2. Invite viewer can read discussions on the entity
    const listInviteRes = await server.fetch(
      authedRequest('/api/discussions/person/per_arthur', { cookie: inviteCookie })
    );
    expect(listInviteRes.status).toBe(200);
    const listed = (await listInviteRes.json()) as {
      entity_type: string;
      entity_id: string;
      current_revision_id: number;
      threads: DiscussionThread[];
    };
    expect(listed.threads).toHaveLength(1);
    expect(listed.current_revision_id).toBe(1);

    // 3. Viewer replies, editor tries to delete viewer's reply -> 403, viewer deletes own reply -> 200
    const replyRes = await server.fetch(
      authedRequest(`/api/discussions/threads/${threadId}/replies`, {
        method: 'POST',
        cookie: viewerCookie,
        body: { body_md: 'I also remember Aunt Nora mentioning March.' },
      })
    );
    expect(replyRes.status).toBe(201);
    const replyBody = (await replyRes.json()) as { comment: { comment_id: string; author_role: string } };
    expect(replyBody.comment.author_role).toBe('viewer');

    const editorDelViewerComment = await server.fetch(
      authedRequest(`/api/discussions/comments/${replyBody.comment.comment_id}`, {
        method: 'DELETE',
        cookie: editorCookie,
      })
    );
    expect(editorDelViewerComment.status).toBe(403);

    const viewerDelOwnComment = await server.fetch(
      authedRequest(`/api/discussions/comments/${replyBody.comment.comment_id}`, {
        method: 'DELETE',
        cookie: viewerCookie,
      })
    );
    expect(viewerDelOwnComment.status).toBe(200);
    expect(await viewerDelOwnComment.json()).toEqual({ deleted: true, thread_deleted: false });

    // 4. Researcher Queue: counts endpoint (RBAC + headers) and editor lists, claims, completes -> sends email with Idempotency-Key
    const anonCountsRes = await server.fetch(authedRequest('/api/research-requests/counts'));
    expect(anonCountsRes.status).toBe(401);

    const viewerCountsRes = await server.fetch(
      authedRequest('/api/research-requests/counts', { cookie: viewerCookie })
    );
    expect(viewerCountsRes.status).toBe(403);

    const inviteCountsRes = await server.fetch(
      authedRequest('/api/research-requests/counts', { cookie: inviteCookie })
    );
    expect(inviteCountsRes.status).toBe(403);

    const editorCountsRes = await server.fetch(
      authedRequest('/api/research-requests/counts', { cookie: editorCookie })
    );
    expect(editorCountsRes.status).toBe(200);
    expect(editorCountsRes.headers.get('cache-control')).toBe('private, no-store');
    expect(await editorCountsRes.json()).toEqual({
      counts: { all: 1, open: 1, in_progress: 0, answered: 0 },
    });

    const adminCountsRes = await server.fetch(
      authedRequest('/api/research-requests/counts', { cookie: adminCookie })
    );
    expect(adminCountsRes.status).toBe(200);
    expect(adminCountsRes.headers.get('cache-control')).toBe('private, no-store');
    expect(await adminCountsRes.json()).toEqual({
      counts: { all: 1, open: 1, in_progress: 0, answered: 0 },
    });

    const queueRes = await server.fetch(
      authedRequest('/api/research-requests?status=open', { cookie: editorCookie })
    );
    expect(queueRes.status).toBe(200);
    const queueJson = (await queueRes.json()) as {
      items: Array<{ thread_id: string; entity_title: string; entity_slug: string }>;
      counts: { all: number; open: number; in_progress: number; answered: number };
    };
    expect(queueJson.counts).toEqual({ all: 1, open: 1, in_progress: 0, answered: 0 });
    expect(queueJson.items[0]!.entity_title).toBe('Arthur Alder');
    expect(queueJson.items[0]!.entity_slug).toBe('arthur-alder');

    const claimRes = await server.fetch(
      authedRequest(`/api/research-requests/${threadId}/claim`, {
        method: 'POST',
        cookie: editorCookie,
      })
    );
    expect(claimRes.status).toBe(200);
    const claimJson = (await claimRes.json()) as { thread: DiscussionThread };
    expect(claimJson.thread.status).toBe('in_progress');
    expect(claimJson.thread.claimed_by_name).toBe('Thomas Alder');
    expect(JSON.stringify(claimJson)).not.toContain('thomas@example.com');
    expect(JSON.stringify(claimJson)).not.toContain('claimed_by_email');

    const completeRes = await server.fetch(
      authedRequest(`/api/research-requests/${threadId}/complete`, {
        method: 'POST',
        cookie: editorCookie,
        body: {
          resolution_summary: 'Confirmed March 1884 in the 1900 Federal Census.',
          linked_sources: [{ id: 'src_1900', title: '1900 Federal Census', kind: 'source' }],
          send_email: true,
        },
      })
    );
    expect(completeRes.status).toBe(200);
    const completeJson = (await completeRes.json()) as {
      thread: DiscussionThread;
      email_sent: boolean;
    };
    expect(completeJson.email_sent).toBe(true);
    expect(completeJson.thread.status).toBe('answered');
    const completionEmailsBeforeRetry = ports.emailSender.sentEmails.filter(
      (e) => e.to === 'clara@example.com' && e.idempotencyKey?.startsWith('research-complete-')
    );
    expect(completionEmailsBeforeRetry).toHaveLength(1);

    // Retry complete does NOT send a second email
    const retryRes = await server.fetch(
      authedRequest(`/api/research-requests/${threadId}/complete`, {
        method: 'POST',
        cookie: editorCookie,
        body: {
          resolution_summary: 'Confirmed March 1884 in the 1900 Federal Census.',
          linked_sources: [],
          send_email: true,
        },
      })
    );
    expect(retryRes.status).toBe(200);
    expect((await retryRes.json()) as { email_sent: boolean; email_skipped_reason?: string }).toMatchObject({
      email_sent: false,
      email_skipped_reason: 'already_sent',
    });
    const completionEmailsAfterRetry = ports.emailSender.sentEmails.filter(
      (e) => e.to === 'clara@example.com' && e.idempotencyKey?.startsWith('research-complete-')
    );
    expect(completionEmailsAfterRetry).toHaveLength(1);

    // 5. Extract signed opt-out link from email -> GET & POST work without CSRF, invalid token fails closed 400
    const listUnsub = completionEmailsAfterRetry[0]!.headers!['List-Unsubscribe']!;
    const unsubUrl = listUnsub.replace(/^<|>$/g, '');
    const unsubPath = `${new URL(unsubUrl).pathname}${new URL(unsubUrl).search}`;

    const badOptOutRes = await server.fetch(
      new Request(`${ORIGIN}/api/discussions/email-opt-out?token=forged.token`)
    );
    expect(badOptOutRes.status).toBe(400);
    const badHtml = await badOptOutRes.text();
    expect(badHtml).toContain('Invalid or expired link');
    expect(badHtml).not.toContain('clara@example.com');

    const getOptOutRes = await server.fetch(new Request(`${ORIGIN}${unsubPath}`));
    expect(getOptOutRes.status).toBe(200);
    const okHtml = await getOptOutRes.text();
    expect(okHtml).toContain('Email notifications turned off');
    expect(okHtml).not.toContain('clara@example.com');

    // RFC 8058 POST without Origin header succeeds
    const postOptOutRes = await server.fetch(
      new Request(`${ORIGIN}${unsubPath}`, {
        method: 'POST',
        headers: { accept: 'application/json' },
      })
    );
    expect(postOptOutRes.status).toBe(200);
    expect(await postOptOutRes.json()).toEqual({
      opted_out: true,
      category: 'research_completion',
    });

    // Viewer can read and toggle preferences via authenticated endpoint
    const prefGetRes = await server.fetch(
      authedRequest('/api/discussions/preferences', { cookie: viewerCookie })
    );
    expect(prefGetRes.status).toBe(200);
    expect(await prefGetRes.json()).toEqual({
      research_email_opt_out: true,
      discussion_reply_email_opt_out: false,
      research_request_alert_opt_out: false,
    });

    const prefSetRes = await server.fetch(
      authedRequest('/api/discussions/preferences', {
        method: 'POST',
        cookie: viewerCookie,
        body: { research_email_opt_out: false },
      })
    );
    expect(prefSetRes.status).toBe(200);
    expect(await prefSetRes.json()).toEqual({
      research_email_opt_out: false,
      discussion_reply_email_opt_out: false,
      research_request_alert_opt_out: false,
    });

    // Admin can delete viewer's thread by deleting its remaining comment
    const createMediaRes = await server.fetch(
      authedRequest('/api/discussions/media/med_mill/threads', {
        method: 'POST',
        cookie: viewerCookie,
        body: {
          anchor: {
            kind: 'media_region',
            media_id: 'med_mill',
            x: 0.1,
            y: 0.2,
            w: 0.3,
            h: 0.3,
            revision_id: 3,
          },
          thread_kind: 'comment',
          body_md: 'Mill wheel detail',
        },
      })
    );
    expect(createMediaRes.status).toBe(201);
    const mediaThread = ((await createMediaRes.json()) as { thread: DiscussionThread }).thread;
    const adminDel = await server.fetch(
      authedRequest(`/api/discussions/comments/${mediaThread.comments[0]!.comment_id}`, {
        method: 'DELETE',
        cookie: adminCookie,
      })
    );
    expect(adminDel.status).toBe(200);
    expect(await adminDel.json()).toEqual({ deleted: true, thread_deleted: true });
  });

  it('enforces strict RBAC for viewer and invite_viewer across wiki mutations, admin, and researcher queue', async () => {
    const { server, ports, adminCookie, viewerCookie, inviteCookie } = await setupServer();

    // Admin can create and update a viewer user, and viewer can complete magic-link auth
    const createViewerRes = await server.fetch(
      authedRequest('/api/admin/users', {
        method: 'POST',
        cookie: adminCookie,
        body: { email: 'nora@example.com', display_name: 'Nora Alder', role: 'viewer' },
      })
    );
    expect(createViewerRes.status).toBe(201);
    const createdUser = (await createViewerRes.json()) as { user: { role: string } };
    expect(createdUser.user.role).toBe('viewer');

    const requestLinkRes = await server.fetch(
      new Request(`${ORIGIN}/api/auth/magic-link/request`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ email: 'nora@example.com' }),
      })
    );
    expect(requestLinkRes.status).toBe(202);
    expect(ports.emailSender.sentMessages).toHaveLength(1);
    const verifyToken = new URL(ports.emailSender.sentMessages[0]!.magicLinkUrl).searchParams.get('token')!;
    const verifyRes = await server.fetch(
      new Request(`${ORIGIN}/api/auth/magic-link/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ token: verifyToken }),
      })
    );
    expect(verifyRes.status).toBe(303);
    expect(verifyRes.headers.get('set-cookie')).toContain(PROD_SESSION_COOKIE_NAME);

    // Negative 403 security matrix for signed-in viewer
    const viewerForbiddenChecks: Array<Promise<Response>> = [
      server.fetch(
        authedRequest('/api/entities/person', {
          method: 'POST',
          cookie: viewerCookie,
          body: {
            entity_id: 'per_new',
            summary: 'Should fail',
            after_json: {
              id: 'per_new',
              slug: 'new',
              full_name: 'New',
              given_name: 'New',
              surname: 'Person',
            },
          },
        })
      ),
      server.fetch(
        authedRequest('/api/entities/person/per_arthur', {
          method: 'PUT',
          cookie: viewerCookie,
          body: { expected_parent_revision_id: 1, summary: 'Should fail', data: { full_name: 'Hacked' } },
        })
      ),
      server.fetch(
        authedRequest('/api/entities/person/per_arthur', {
          method: 'DELETE',
          cookie: viewerCookie,
          body: { expected_parent_revision_id: 1, summary: 'Should fail' },
        })
      ),
      server.fetch(
        authedRequest('/api/entities/person/per_arthur/restore', {
          method: 'POST',
          cookie: viewerCookie,
          body: { expected_parent_revision_id: 1, summary: 'Should fail' },
        })
      ),
      server.fetch(
        authedRequest('/api/revisions/1/revert', {
          method: 'POST',
          cookie: viewerCookie,
          body: { summary: 'Should fail' },
        })
      ),
      server.fetch(
        authedRequest('/api/revisions/1/review', {
          method: 'POST',
          cookie: viewerCookie,
          body: { note: 'Should fail' },
        })
      ),
      server.fetch(
        authedRequest('/api/batches', {
          method: 'POST',
          cookie: viewerCookie,
          body: { batch_id: 'bat_1', operations: [] },
        })
      ),
      server.fetch(
        authedRequest('/api/media/upload', {
          method: 'POST',
          cookie: viewerCookie,
          body: {},
        })
      ),
      server.fetch(
        authedRequest('/api/pronunciation/generate', {
          method: 'POST',
          cookie: viewerCookie,
          body: { entity_type: 'person', entity_id: 'per_arthur' },
        })
      ),
      server.fetch(
        authedRequest('/api/pronunciations/Alder', {
          method: 'PUT',
          cookie: viewerCookie,
          body: { phonetic: 'AWL-der' },
        })
      ),
      server.fetch(
        authedRequest('/api/talk/person/per_arthur', {
          method: 'POST',
          cookie: viewerCookie,
          body: { body_md: 'Should fail on legacy talk' },
        })
      ),
      server.fetch(
        authedRequest('/api/invites/personal', {
          method: 'POST',
          cookie: viewerCookie,
          body: {},
        })
      ),
      server.fetch(authedRequest('/api/admin/users', { cookie: viewerCookie })),
      server.fetch(authedRequest('/api/research-requests', { cookie: viewerCookie })),
      server.fetch(
        authedRequest('/api/research-requests/thr_any/claim', {
          method: 'POST',
          cookie: viewerCookie,
        })
      ),
      server.fetch(
        authedRequest('/api/research-requests/thr_any/complete', {
          method: 'POST',
          cookie: viewerCookie,
          body: { resolution_summary: 'Denied', linked_sources: [] },
        })
      ),
    ];

    const viewerResults = await Promise.all(viewerForbiddenChecks);
    for (const res of viewerResults) {
      expect(res.status).toBe(403);
    }

    // invite_viewer stays strictly read-only: 403 on all discussion writes & researcher queue
    const inviteForbidden = await Promise.all([
      server.fetch(
        authedRequest('/api/discussions/person/per_arthur/threads', {
          method: 'POST',
          cookie: inviteCookie,
          body: {
            anchor: { kind: 'whole_entity', revision_id: 1 },
            thread_kind: 'comment',
            body_md: 'Blocked invite write',
          },
        })
      ),
      server.fetch(
        authedRequest('/api/discussions/threads/thr_1/replies', {
          method: 'POST',
          cookie: inviteCookie,
          body: { body_md: 'Blocked invite reply' },
        })
      ),
      server.fetch(
        authedRequest('/api/discussions/comments/cmt_1', {
          method: 'DELETE',
          cookie: inviteCookie,
        })
      ),
      server.fetch(
        authedRequest('/api/discussions/preferences', {
          method: 'POST',
          cookie: inviteCookie,
          body: { research_email_opt_out: true },
        })
      ),
      server.fetch(authedRequest('/api/research-requests', { cookie: inviteCookie })),
      server.fetch(authedRequest('/api/research-requests/counts', { cookie: inviteCookie })),
    ]);
    for (const res of inviteForbidden) {
      expect(res.status).toBe(403);
    }

    // CSRF rejection without Origin header on cookie-authenticated write
    const csrfRes = await server.fetch(
      authedRequest('/api/discussions/person/per_arthur/threads', {
        method: 'POST',
        cookie: viewerCookie,
        origin: null,
        body: {
          anchor: { kind: 'whole_entity', revision_id: 1 },
          thread_kind: 'comment',
          body_md: 'Missing origin',
        },
      })
    );
    expect(csrfRes.status).toBe(403);
  });

  it('serves historical revision snapshots with living-person redaction on GET /api/revisions/:revisionId', async () => {
    const privateCtx = await setupServer('private');
    const [arthurRev, mayaRev, _millRev, mayaMediaRev] = privateCtx.seededRevisions;

    // Deceased snapshot returned for viewer & invite_viewer
    const deceasedRes = await privateCtx.server.fetch(
      authedRequest(`/api/revisions/${arthurRev!.revision_id}`, { cookie: privateCtx.inviteCookie })
    );
    expect(deceasedRes.status).toBe(200);
    const deceasedJson = (await deceasedRes.json()) as {
      revision_id: number;
      entity_type: string;
      entity_id: string;
      summary: string;
      data: Record<string, unknown>;
    };
    expect(deceasedJson.entity_id).toBe('per_arthur');
    expect(deceasedJson.data['full_name']).toBe('Arthur Alder');
    expect(deceasedJson.data['birth_edtf']).toBe('1884-03-14');

    // Living person snapshot strips exact month/day (year-only) and portrait URL in private mode
    const livingRes = await privateCtx.server.fetch(
      authedRequest(`/api/revisions/${mayaRev!.revision_id}`, { cookie: privateCtx.viewerCookie })
    );
    expect(livingRes.status).toBe(200);
    const livingJson = (await livingRes.json()) as { data: Record<string, unknown> };
    expect(livingJson.data['birth_edtf']).toBe('1994');
    expect(livingJson.data['portrait_url']).toBeNull();

    // Living-linked media snapshot fails closed with 404 under stripLivingPortraits
    const livingMediaRes = await privateCtx.server.fetch(
      authedRequest(`/api/revisions/${mayaMediaRev!.revision_id}`, { cookie: privateCtx.viewerCookie })
    );
    expect(livingMediaRes.status).toBe(404);

    // Unknown revision returns 404
    const missingRes = await privateCtx.server.fetch(
      authedRequest('/api/revisions/99999', { cookie: privateCtx.viewerCookie })
    );
    expect(missingRes.status).toBe(404);

    // Public mode: anonymous can read deceased snapshot & discussions, living person name redacted to 'Living', living discussions return 404
    const publicCtx = await setupServer('public');
    const [pubArthurRev, pubMayaRev] = publicCtx.seededRevisions;

    const pubDeceasedRev = await publicCtx.server.fetch(
      new Request(`${ORIGIN}/api/revisions/${pubArthurRev!.revision_id}`)
    );
    expect(pubDeceasedRev.status).toBe(200);

    const pubLivingRev = await publicCtx.server.fetch(
      new Request(`${ORIGIN}/api/revisions/${pubMayaRev!.revision_id}`)
    );
    expect(pubLivingRev.status).toBe(200);
    const pubLivingJson = (await pubLivingRev.json()) as { data: Record<string, unknown> };
    expect(pubLivingJson.data['full_name']).toBe('Living');
    expect(pubLivingJson.data['birth_edtf']).toBe('');

    const pubDeceasedDisc = await publicCtx.server.fetch(
      new Request(`${ORIGIN}/api/discussions/person/per_arthur`)
    );
    expect(pubDeceasedDisc.status).toBe(200);

    const pubLivingDisc = await publicCtx.server.fetch(
      new Request(`${ORIGIN}/api/discussions/person/per_maya`)
    );
    expect(pubLivingDisc.status).toBe(404);
  });

  it('handles validation errors, opt-out POST body variants, and viewer RBAC in recipes and revision author guards', async () => {
    const { server, ports, editorCookie, viewerCookie } = await setupServer();

    // Invalid entityType and invalid research status -> 400
    expect(
      (
        await server.fetch(
          authedRequest('/api/discussions/invalid_kind/per_arthur', { cookie: viewerCookie })
        )
      ).status
    ).toBe(400);
    expect(
      (await server.fetch(authedRequest('/api/research-requests?status=bogus', { cookie: editorCookie })))
        .status
    ).toBe(400);

    // Opt-out POST via JSON body and form-urlencoded body + bad JSON/missing token -> 400 JSON
    const badJsonOptOut = await server.fetch(
      new Request(`${ORIGIN}/api/discussions/email-opt-out`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: '{invalid',
      })
    );
    expect(badJsonOptOut.status).toBe(400);

    const formMissingToken = await server.fetch(
      new Request(`${ORIGIN}/api/discussions/email-opt-out`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: 'token=bad.token',
      })
    );
    expect(formMissingToken.status).toBe(400);

    // Create a research request & complete it to grab a real signed token, then test JSON body POST opt-out
    const reqRes = await server.fetch(
      authedRequest('/api/discussions/person/per_arthur/threads', {
        method: 'POST',
        cookie: viewerCookie,
        body: {
          anchor: { kind: 'whole_entity', revision_id: 1 },
          thread_kind: 'research_request',
          body_md: 'Check Arthur marriage record',
          notify_on_complete: true,
        },
      })
    );
    const reqThread = ((await reqRes.json()) as { thread: DiscussionThread }).thread;
    await server.fetch(
      authedRequest(`/api/research-requests/${reqThread.thread_id}/complete`, {
        method: 'POST',
        cookie: editorCookie,
        body: { resolution_summary: 'Found 1907 marriage license.', linked_sources: [], send_email: true },
      })
    );
    const listUnsub = ports.emailSender.sentEmails.at(-1)!.headers!['List-Unsubscribe']!;
    const rawToken = new URL(listUnsub.replace(/^<|>$/g, '')).searchParams.get('token')!;

    const jsonBodyOptOut = await server.fetch(
      new Request(`${ORIGIN}/api/discussions/email-opt-out`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ token: rawToken }),
      })
    );
    expect(jsonBodyOptOut.status).toBe(200);
    expect(await jsonBodyOptOut.json()).toEqual({
      opted_out: true,
      category: 'research_completion',
    });

    // Viewer cannot be used as a RevisionAuthor
    expect(() =>
      principalToRevisionAuthor({
        kind: 'user',
        email: 'clara@example.com',
        display_name: 'Clara Alder',
        role: 'viewer',
      })
    ).toThrow(/Editor privileges are required/);

    // Viewer RBAC in recipes plugin permission helpers (Signed-in members allows signed-in viewers to star & comment)
    const viewerPrincipal = {
      kind: 'user' as const,
      email: 'clara@example.com',
      display_name: 'Clara Alder',
      role: 'viewer' as const,
    };
    expect(canCreateOrEditRecipe(viewerPrincipal, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(false);
    expect(canCommentOnRecipe(viewerPrincipal, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(true);
    expect(
      canCommentOnRecipe(viewerPrincipal, { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, comment_min_role: 'admin' })
    ).toBe(false);
    expect(
      canStarRecipe(viewerPrincipal, { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, star_min_role: 'viewer' })
    ).toBe(true);
    expect(
      canStarRecipe(viewerPrincipal, { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, star_min_role: 'editor' })
    ).toBe(true);
    expect(
      computeRecipePermissions(
        viewerPrincipal,
        { created_by_id: 'clara@example.com' },
        DEFAULT_RECIPES_RUNTIME_SETTINGS
      )
    ).toEqual({
      can_edit: false,
      can_delete: false,
      can_upload: false,
      can_star: true,
      can_comment: true,
    });

    // Public-mode archive still strictly enforces editor/admin RBAC and non-cacheable headers on /api/research-requests/counts
    const publicCtx = await setupServer('public');
    expect((await publicCtx.server.fetch(authedRequest('/api/research-requests/counts'))).status).toBe(401);
    expect(
      (
        await publicCtx.server.fetch(
          authedRequest('/api/research-requests/counts', { cookie: publicCtx.viewerCookie })
        )
      ).status
    ).toBe(403);
    expect(
      (
        await publicCtx.server.fetch(
          authedRequest('/api/research-requests/counts', { cookie: publicCtx.inviteCookie })
        )
      ).status
    ).toBe(403);
    const publicEditorCounts = await publicCtx.server.fetch(
      authedRequest('/api/research-requests/counts', { cookie: publicCtx.editorCookie })
    );
    expect(publicEditorCounts.status).toBe(200);
    expect(publicEditorCounts.headers.get('cache-control')).toBe('private, no-store');
    expect(await publicEditorCounts.json()).toEqual({
      counts: { all: 0, open: 0, in_progress: 0, answered: 0 },
    });
  });

  it('supports independent GET/POST /api/discussions/preferences toggles and category-scoped one-click opt-out links', async () => {
    const { server, ports, viewerCookie, editorCookie } = await setupServer('private');

    // Editor toggles only research_request_alert_opt_out -> other flags remain false
    const setAlertPref = await server.fetch(
      authedRequest('/api/discussions/preferences', {
        method: 'POST',
        cookie: editorCookie,
        body: { research_request_alert_opt_out: true },
      })
    );
    expect(setAlertPref.status).toBe(200);
    expect(await setAlertPref.json()).toEqual({
      research_email_opt_out: false,
      discussion_reply_email_opt_out: false,
      research_request_alert_opt_out: true,
    });

    // Empty body is rejected with 400
    const emptyPref = await server.fetch(
      authedRequest('/api/discussions/preferences', {
        method: 'POST',
        cookie: editorCookie,
        body: {},
      })
    );
    expect(emptyPref.status).toBe(400);

    // Viewer starts a comment thread and Editor replies -> Viewer receives reply alert with discussion_reply opt-out link
    const threadRes = await server.fetch(
      authedRequest('/api/discussions/person/per_arthur/threads', {
        method: 'POST',
        cookie: viewerCookie,
        body: {
          anchor: { kind: 'whole_entity', revision_id: 1 },
          thread_kind: 'comment',
          body_md: 'Does anyone have Arthur birth certificate?',
          notify_on_complete: false,
        },
      })
    );
    expect(threadRes.status).toBe(201);
    const createdThread = ((await threadRes.json()) as { thread: DiscussionThread }).thread;

    ports.emailSender.sentEmails.length = 0;
    const replyRes = await server.fetch(
      authedRequest(`/api/discussions/threads/${createdThread.thread_id}/replies`, {
        method: 'POST',
        cookie: editorCookie,
        body: { body_md: 'Yes, uploaded to sources.' },
      })
    );
    expect(replyRes.status).toBe(201);

    const replyEmail = ports.emailSender.sentEmails.find((e) => e.to === 'clara@example.com');
    expect(replyEmail).toBeDefined();
    const listUnsub = replyEmail!.headers!['List-Unsubscribe']!;
    const unsubUrl = listUnsub.replace(/^<|>$/g, '');
    const unsubPath = `${new URL(unsubUrl).pathname}${new URL(unsubUrl).search}`;

    const optOutRes = await server.fetch(
      new Request(`${ORIGIN}${unsubPath}`, {
        method: 'POST',
        headers: { accept: 'application/json' },
      })
    );
    expect(optOutRes.status).toBe(200);
    expect(await optOutRes.json()).toEqual({
      opted_out: true,
      category: 'discussion_reply',
    });

    // Only discussion_reply_email_opt_out flipped for Clara; research_email_opt_out remains false
    const claraPrefs = await server.fetch(
      authedRequest('/api/discussions/preferences', { cookie: viewerCookie })
    );
    expect(claraPrefs.status).toBe(200);
    expect(await claraPrefs.json()).toEqual({
      research_email_opt_out: false,
      discussion_reply_email_opt_out: true,
      research_request_alert_opt_out: false,
    });
  });

  it('rejects oversized POST /api/discussions/email-opt-out payloads (>8 KiB) with HTTP 413', async () => {
    const { server } = await setupServer('private');
    const oversizedPadding = 'a'.repeat(9 * 1024);

    const jsonRes = await server.fetch(
      new Request(`${ORIGIN}/api/discussions/email-opt-out`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({ token: oversizedPadding }),
      })
    );
    expect(jsonRes.status).toBe(413);
    const jsonBody = (await jsonRes.json()) as { error: { code: string } };
    expect(jsonBody.error.code).toBe('PAYLOAD_TOO_LARGE');

    const formRes = await server.fetch(
      new Request(`${ORIGIN}/api/discussions/email-opt-out`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'text/html',
        },
        body: `token=${oversizedPadding}`,
      })
    );
    expect(formRes.status).toBe(413);
    expect(formRes.headers.get('content-type')).toContain('text/html');
  });
});
