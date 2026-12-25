import {
  asRevisionId,
  type CallerPrincipal,
  parseKinloomConfig,
  type TransactionalEmailMessage,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { deriveActorKey, deriveUserActorKey } from '../actorKey.js';
import { createInMemoryServerPorts, InMemoryDiscussionStore } from '../adapters/inMemory.js';
import { KinloomHttpError } from '../errors.js';
import { createKinloomServer, signSessionToken } from '../index.js';
import { DiscussionService } from './discussionService.js';
import {
  buildDiscussionOptOutUrl,
  buildDiscussionThreadDeepLink,
  buildResearchCompletionIdempotencyKey,
  DISCUSSION_OPT_OUT_TOKEN_TTL_SECONDS,
  renderResearchCompletionEmail,
  signDiscussionOptOutToken,
  verifyDiscussionOptOutToken,
} from './researchCompletionEmail.js';

const TEST_SECRET = 'test-discussion-session-secret-0123456789abcdef';
const PREV_SECRET = 'prev-discussion-session-secret-fedcba9876543210';
const ORIGIN = 'https://archive.example.com';

const SITE_CONFIG = parseKinloomConfig({
  schemaVersion: 1,
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_ARCHIVE',
    description: 'Synthetic archive for discussion tests.',
  },
  brand: { canonicalUrl: ORIGIN },
  privacy: { livingCutoffYears: 110, stripLivingPortraits: true, referenceYear: 2026 },
});

const ADMIN_PRINCIPAL: Extract<CallerPrincipal, { kind: 'user' }> = {
  kind: 'user',
  email: 'steward@example.org',
  display_name: 'Alex Steward',
  role: 'admin',
};

const EDITOR_PRINCIPAL: Extract<CallerPrincipal, { kind: 'user' }> = {
  kind: 'user',
  email: 'thomas@example.com',
  display_name: 'Thomas Alder',
  role: 'editor',
};

const VIEWER_PRINCIPAL: Extract<CallerPrincipal, { kind: 'user' }> = {
  kind: 'user',
  email: 'clara@example.com',
  display_name: 'Clara Alder',
  role: 'viewer',
};

const INVITE_PRINCIPAL: CallerPrincipal = {
  kind: 'invite_viewer',
  invite_token: 'inv_alder_family_read',
  label: 'Alder Cousin Link',
};

async function seedFixtureArchive() {
  const ports = createInMemoryServerPorts(SITE_CONFIG, { initialIso: '2026-06-15T12:00:00.000Z' });

  await ports.repository.upsertUser({
    email: ADMIN_PRINCIPAL.email,
    display_name: ADMIN_PRINCIPAL.display_name,
    role: 'admin',
    added_by: 'bootstrap',
    added_at: '2026-01-01T00:00:00.000Z',
    last_login_at: '2026-06-01T00:00:00.000Z',
  });
  await ports.repository.upsertUser({
    email: EDITOR_PRINCIPAL.email,
    display_name: EDITOR_PRINCIPAL.display_name,
    role: 'editor',
    added_by: ADMIN_PRINCIPAL.email,
    added_at: '2026-01-02T00:00:00.000Z',
    last_login_at: '2026-06-02T00:00:00.000Z',
  });
  await ports.repository.upsertUser({
    email: VIEWER_PRINCIPAL.email,
    display_name: VIEWER_PRINCIPAL.display_name,
    role: 'viewer',
    added_by: ADMIN_PRINCIPAL.email,
    added_at: '2026-01-03T00:00:00.000Z',
    last_login_at: '2026-06-03T00:00:00.000Z',
    research_email_opt_out: false,
  });

  await ports.repository.commitAtomicMutations({
    batch_id: null,
    author: {
      author_id: ADMIN_PRINCIPAL.email,
      author_name: ADMIN_PRINCIPAL.display_name,
      author_type: 'human',
    },
    nowIso: '2026-06-01T12:00:00.000Z',
    operations: [
      {
        action: 'create',
        entity_type: 'person',
        entity_id: 'per_deceased',
        expected_parent_revision_id: null,
        summary: 'Seed deceased ancestor',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'per_deceased',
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
        entity_id: 'per_living',
        expected_parent_revision_id: null,
        summary: 'Seed living relative',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'per_living',
          slug: 'maya-alder-living',
          full_name: 'Maya Alder',
          given_name: 'Maya',
          surname: 'Alder',
          is_living: true,
          birth_edtf: '1994-07-19',
          death_edtf: '',
        },
      },
      {
        action: 'create',
        entity_type: 'place',
        entity_id: 'plc_mill',
        expected_parent_revision_id: null,
        summary: 'Seed historic place',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'plc_mill',
          slug: 'cedar-creek-mill',
          name: 'Cedar Creek Mill',
          full_name: 'Cedar Creek Mill, Oregon',
          place_type: 'town',
          parent_id: null,
          lat: 44.5,
          lng: -123.2,
        },
      },
      {
        action: 'create',
        entity_type: 'source',
        entity_id: 'src_1910_census',
        expected_parent_revision_id: null,
        summary: 'Seed census source',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'src_1910_census',
          citation: '1910 Federal Census, Linn County, Oregon, Sheet 4B',
          source_type: 'census',
        },
      },
      {
        action: 'create',
        entity_type: 'event',
        entity_id: 'evt_deceased',
        expected_parent_revision_id: null,
        summary: 'Seed deceased event',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'evt_deceased',
          title: 'Mill Opening',
          scope: 'family',
          event_kind: 'point_event',
          edtf_date: '1908-05-01',
          place_id: 'plc_mill',
          summary: 'Arthur opened the timber mill.',
          participants: [{ person_id: 'per_deceased', role: 'founder' }],
        },
      },
      {
        action: 'create',
        entity_type: 'event',
        entity_id: 'evt_living',
        expected_parent_revision_id: null,
        summary: 'Seed living event',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'evt_living',
          title: 'Maya Graduation 2016',
          scope: 'family',
          event_kind: 'point_event',
          edtf_date: '2016-06-12',
          place_id: 'plc_mill',
          summary: 'Secret living event details 2016.',
          participants: [{ person_id: 'per_living', role: 'graduate' }],
        },
      },
      {
        action: 'create',
        entity_type: 'media',
        entity_id: 'med_deceased',
        expected_parent_revision_id: null,
        summary: 'Seed deceased photo',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'med_deceased',
          kind: 'family_photo',
          person_ids: ['per_deceased'],
          file: '/media/alder-1908.jpg',
          caption: 'Arthur at the mill, 1908',
        },
      },
      {
        action: 'create',
        entity_type: 'media',
        entity_id: 'med_living',
        expected_parent_revision_id: null,
        summary: 'Seed living media',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'med_living',
          kind: 'family_photo',
          person_ids: ['per_living'],
          event_id: 'evt_living',
          file: '/media/maya-2016.jpg',
          caption: 'Maya portrait private caption',
        },
      },
      {
        action: 'create',
        entity_type: 'narrative',
        entity_id: 'nar_living',
        expected_parent_revision_id: null,
        summary: 'Seed living narrative',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'nar_living',
          slug: 'family-reunion-2020',
          title: 'Family Reunion 2020',
          body_md: 'Notes about the reunion.',
          subject_person_id: 'per_living',
          person_ids: ['per_living'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
        },
      },
    ],
  });

  const service = new DiscussionService({
    repository: ports.repository,
    discussionStore: ports.discussionStore,
    emailSender: ports.emailSender,
    clock: ports.clock,
    siteConfig: SITE_CONFIG,
    sessionSecret: TEST_SECRET,
    previousSessionSecret: PREV_SECRET,
    mode: 'private',
    writeRateLimitMaxPerWindow: 25,
    writeRateLimitWindowMs: 60_000,
  });

  return { ports, service };
}

describe('DiscussionService and researchCompletionEmail', () => {
  it('derives non-reversible actor keys and never leaks raw emails in thread/queue payloads', async () => {
    const key1 = await deriveUserActorKey('Clara@Example.COM ');
    const key2 = await deriveActorKey(VIEWER_PRINCIPAL);
    expect(key1).toMatch(/^usr_[0-9a-f]{24}$/);
    expect(key1).toBe(key2);
    expect(await deriveActorKey(INVITE_PRINCIPAL)).toMatch(/^inv_[0-9a-f]{24}$/);
    expect(await deriveActorKey({ kind: 'anonymous' })).toBeNull();

    const { service } = await seedFixtureArchive();
    const created = await service.createThread({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: {
          kind: 'text_quote',
          field: 'biography',
          exact: 'born in 1884',
          prefix: 'Arthur was ',
          suffix: ' in Oregon',
          revision_id: 1,
        },
        thread_kind: 'research_request',
        body_md: 'Can we confirm the exact birth county?',
        notify_on_complete: true,
      },
    });

    const claimed = await service.claimResearchRequest({
      threadId: created.thread_id,
      principal: EDITOR_PRINCIPAL,
    });
    const queue = await service.listResearchRequests({ principal: EDITOR_PRINCIPAL });
    const serialized = JSON.stringify({ created, claimed, queue });

    expect(serialized).not.toContain('clara@example.com');
    expect(serialized).not.toContain('thomas@example.com');
    expect(serialized).not.toContain('author_id');
    expect(serialized).not.toContain('claimed_by_email');
    expect(created.author_key).toBe(key1);
    expect(claimed.claimed_by_name).toBe('Thomas Alder');
  });

  it('handles text_quote, media_region, whole_entity threads, replies, soft-delete rules, and rate limits', async () => {
    const { service, ports } = await seedFixtureArchive();

    const quoteThread = await service.createThread({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: {
          kind: 'text_quote',
          field: 'biography',
          exact: 'Cedar Creek',
          prefix: '',
          suffix: '',
          revision_id: 999, // clamped to entity current_revision_id
        },
        thread_kind: 'comment',
        body_md: 'Opening quote note.',
        notify_on_complete: true,
      },
    });
    expect(quoteThread.revision_id).toBe(1);
    expect(quoteThread.anchor.revision_id).toBe(1);
    expect(quoteThread.notify_on_complete).toBe(false);

    const mediaThread = await service.createThread({
      entityType: 'media',
      entityId: 'med_deceased',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: {
          kind: 'media_region',
          media_id: 'med_deceased',
          x: 0.2,
          y: 0.15,
          w: 0.3,
          h: 0.25,
          revision_id: 1,
        },
        thread_kind: 'comment',
        body_md: 'Is that Arthur standing on the left?',
        notify_on_complete: false,
      },
    });
    expect(mediaThread.anchor_kind).toBe('media_region');

    const wholeThread = await service.createThread({
      entityType: 'place',
      entityId: 'plc_mill',
      principal: EDITOR_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'comment',
        body_md: 'Mill burned in 1922.',
        notify_on_complete: false,
      },
    });
    expect(wholeThread.anchor_kind).toBe('whole_entity');

    // Reply appended and ordered
    ports.clock.advanceMs(5_000);
    const reply = await service.addReply({
      threadId: quoteThread.thread_id,
      principal: EDITOR_PRINCIPAL,
      input: { body_md: 'Confirmed in county deeds.' },
    });
    expect(reply.author_role).toBe('editor');

    // Non-author viewer cannot delete editor reply
    await expect(
      service.deleteComment({ commentId: reply.comment_id, principal: VIEWER_PRINCIPAL })
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Deleting reply leaves thread active
    const delReply = await service.deleteComment({
      commentId: reply.comment_id,
      principal: EDITOR_PRINCIPAL,
    });
    expect(delReply).toEqual({ deleted: true, thread_deleted: false });

    // Admin can delete viewer's sole remaining opening comment -> soft-deletes thread too
    const openingId = quoteThread.comments[0]!.comment_id;
    const delOpening = await service.deleteComment({
      commentId: openingId,
      principal: ADMIN_PRINCIPAL,
    });
    expect(delOpening).toEqual({ deleted: true, thread_deleted: true });

    const listedAfterDelete = await service.listEntityDiscussions({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
    });
    expect(listedAfterDelete.threads).toHaveLength(0);

    // Rate limit test with tight limit (advance clock past prior 60s window first)
    ports.clock.advanceMs(61_000);
    const tightService = new DiscussionService({
      repository: ports.repository,
      discussionStore: ports.discussionStore,
      emailSender: ports.emailSender,
      clock: ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
      writeRateLimitMaxPerWindow: 2,
      writeRateLimitWindowMs: 60_000,
    });
    for (let i = 0; i < 2; i += 1) {
      await tightService.addReply({
        threadId: wholeThread.thread_id,
        principal: VIEWER_PRINCIPAL,
        input: { body_md: `Note ${i}` },
      });
    }
    await expect(
      tightService.addReply({
        threadId: wholeThread.thread_id,
        principal: VIEWER_PRINCIPAL,
        input: { body_md: 'Too fast' },
      })
    ).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED' });

    // Store-backed rate limit persists across fresh DiscussionService instances (simulating Worker fetches)
    const freshWorkerService = new DiscussionService({
      repository: ports.repository,
      discussionStore: ports.discussionStore,
      emailSender: ports.emailSender,
      clock: ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
      writeRateLimitMaxPerWindow: 2,
      writeRateLimitWindowMs: 60_000,
    });
    await expect(
      freshWorkerService.addReply({
        threadId: wholeThread.thread_id,
        principal: VIEWER_PRINCIPAL,
        input: { body_md: 'Blocked across isolates' },
      })
    ).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED' });

    ports.clock.advanceMs(61_000);
    const afterWindow = await freshWorkerService.addReply({
      threadId: wholeThread.thread_id,
      principal: VIEWER_PRINCIPAL,
      input: { body_md: 'Allowed after window' },
    });
    expect(afterWindow.body_md).toBe('Allowed after window');
  });

  it('completes research requests, dispatches Resend email idempotently, and supports retry after transient failure', async () => {
    const { service, ports } = await seedFixtureArchive();

    const req = await service.createThread({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: {
          kind: 'text_quote',
          field: 'biography',
          exact: 'born 1884',
          prefix: 'Arthur Alder, ',
          suffix: ' in Linn County',
          revision_id: 1,
        },
        thread_kind: 'research_request',
        body_md: 'Please check the 1910 Federal Census for Arthur.',
        notify_on_complete: true,
      },
    });

    // Claim idempotency + conflict checks
    const claimed1 = await service.claimResearchRequest({
      threadId: req.thread_id,
      principal: EDITOR_PRINCIPAL,
    });
    expect(claimed1.status).toBe('in_progress');
    const claimed2 = await service.claimResearchRequest({
      threadId: req.thread_id,
      principal: EDITOR_PRINCIPAL,
    });
    expect(claimed2.status).toBe('in_progress');
    await expect(
      service.claimResearchRequest({ threadId: req.thread_id, principal: ADMIN_PRINCIPAL })
    ).rejects.toMatchObject({ status: 409, code: 'ALREADY_CLAIMED' });

    // Complete request and capture email
    const completed = await service.completeResearchRequest({
      threadId: req.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: {
        resolution_summary: 'Verified Arthur Alder age 26 in 1910 Census Sheet 4B.',
        linked_sources: [
          { id: 'src_1910_census', title: '1910 Federal Census, Linn County, Sheet 4B', kind: 'source' },
        ],
        send_email: true,
      },
    });

    expect(completed.email_sent).toBe(true);
    expect(completed.thread.status).toBe('answered');
    expect(completed.thread.completion_email_sent_at).not.toBeNull();
    expect(completed.thread.comments.some((c) => c.is_resolution)).toBe(true);
    expect(ports.emailSender.sentEmails).toHaveLength(1);

    const sent = ports.emailSender.sentEmails[0]!;
    expect(sent.to).toBe(VIEWER_PRINCIPAL.email);
    expect(sent.idempotencyKey).toBe(buildResearchCompletionIdempotencyKey(req.thread_id));
    expect(sent.subject).toContain('Arthur Alder');
    expect(sent.html).toContain('prefers-color-scheme: dark');
    expect(sent.html).toContain('Verified Arthur Alder age 26');
    expect(sent.html).toContain('1910 Federal Census, Linn County, Sheet 4B');
    expect(sent.html).toContain(
      `/person/arthur-alder?discussion=1&amp;thread=${encodeURIComponent(req.thread_id)}`
    );
    expect(sent.text).toContain(
      `/person/arthur-alder?discussion=1&thread=${encodeURIComponent(req.thread_id)}`
    );
    expect(sent.headers?.['List-Unsubscribe']).toContain('/api/discussions/email-opt-out?token=');
    expect(sent.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');

    // Retry complete is strictly idempotent and NEVER sends a second email
    const retry = await service.completeResearchRequest({
      threadId: req.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: {
        resolution_summary: 'Duplicate retry',
        linked_sources: [],
        send_email: true,
      },
    });
    expect(retry.email_sent).toBe(false);
    expect(retry.email_skipped_reason).toBe('already_sent');
    expect(ports.emailSender.sentEmails).toHaveLength(1);

    // Claiming an answered request fails with 409
    await expect(
      service.claimResearchRequest({ threadId: req.thread_id, principal: EDITOR_PRINCIPAL })
    ).rejects.toMatchObject({ status: 409, code: 'INVALID_STATUS_TRANSITION' });

    // Transient delivery failure saves answer, then retry sends once
    let shouldFail = true;
    const flakyEmails: TransactionalEmailMessage[] = [];
    const flakyService = new DiscussionService({
      repository: ports.repository,
      discussionStore: ports.discussionStore,
      emailSender: {
        configured: true,
        async sendMagicLink() {},
        async sendEmail(msg) {
          if (shouldFail) {
            throw new Error('Resend 503 temporary outage');
          }
          flakyEmails.push(msg);
          return { messageId: 'resend_retry_1' };
        },
      },
      clock: ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
    });
    const req2 = await flakyService.createThread({
      entityType: 'place',
      entityId: 'plc_mill',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'When did the mill close?',
        notify_on_complete: true,
      },
    });
    const failedDelivery = await flakyService.completeResearchRequest({
      threadId: req2.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: { resolution_summary: 'Closed in 1922.', linked_sources: [], send_email: true },
    });
    expect(failedDelivery.email_sent).toBe(false);
    expect(failedDelivery.email_skipped_reason).toBe('delivery_failed');
    expect(failedDelivery.thread.status).toBe('answered');
    expect(failedDelivery.thread.completion_email_sent_at).toBeNull();

    shouldFail = false;
    const recovered = await flakyService.completeResearchRequest({
      threadId: req2.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: { resolution_summary: 'Closed in 1922.', linked_sources: [], send_email: true },
    });
    expect(recovered.email_sent).toBe(true);
    expect(flakyEmails).toHaveLength(1);
    expect(flakyEmails[0]!.idempotencyKey).toBe(buildResearchCompletionIdempotencyKey(req2.thread_id));
  });

  it('enforces the living-person email redaction fence for living person, media, event, narrative, and linked living sources', async () => {
    const { service, ports } = await seedFixtureArchive();

    const assertRedactedEmail = (sent: TransactionalEmailMessage, forbiddenTokens: readonly string[]) => {
      const combined = `${sent.subject}\n${sent.html}\n${sent.text}`;
      for (const forbidden of forbiddenTokens) {
        expect(combined).not.toContain(forbidden);
      }
      expect(sent.subject).toContain('Your family archive research request has an answer');
      expect(sent.text).toContain('A researcher answered your family archive request.');
      expect(sent.headers?.['List-Unsubscribe']).toContain('/api/discussions/email-opt-out?token=');
    };

    // 1. Direct living person
    const livingPersonReq = await service.createThread({
      entityType: 'person',
      entityId: 'per_living',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: {
          kind: 'text_quote',
          field: 'biography',
          exact: 'SECRET_QUOTE_LIVING_PERSON',
          prefix: '',
          suffix: '',
          revision_id: 1,
        },
        thread_kind: 'research_request',
        body_md: 'Check Maya birth year',
        notify_on_complete: true,
      },
    });
    await service.completeResearchRequest({
      threadId: livingPersonReq.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: {
        resolution_summary: 'SECRET_FINDING_1994_BIRTH_HOSPITAL',
        linked_sources: [{ id: 'src_1910_census', title: 'SECRET_SOURCE_TITLE_LIVING', kind: 'source' }],
        send_email: true,
      },
    });
    const email1 = ports.emailSender.sentEmails.at(-1)!;
    assertRedactedEmail(email1, [
      'Maya Alder',
      'maya-alder-living',
      'SECRET_QUOTE_LIVING_PERSON',
      'SECRET_FINDING_1994_BIRTH_HOSPITAL',
      'SECRET_SOURCE_TITLE_LIVING',
      '1994',
    ]);
    // Deep link uses opaque entity_id, NOT name slug
    expect(email1.text).toContain(
      `/person/per_living?discussion=1&thread=${encodeURIComponent(livingPersonReq.thread_id)}`
    );

    // 2. Event linked to a living person
    const livingEventReq = await service.createThread({
      entityType: 'event',
      entityId: 'evt_living',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Confirm graduation date',
        notify_on_complete: true,
      },
    });
    await service.completeResearchRequest({
      threadId: livingEventReq.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: {
        resolution_summary: 'SECRET_EVENT_FINDING_JUNE_2016',
        linked_sources: [{ id: 'src_1910_census', title: 'SECRET_EVENT_SOURCE', kind: 'source' }],
        send_email: true,
      },
    });
    assertRedactedEmail(ports.emailSender.sentEmails.at(-1)!, [
      'Maya',
      'Graduation 2016',
      'SECRET_EVENT_FINDING_JUNE_2016',
      'SECRET_EVENT_SOURCE',
    ]);

    // 3. Narrative linked to a living person
    const livingNarReq = await service.createThread({
      entityType: 'narrative',
      entityId: 'nar_living',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Who hosted the reunion?',
        notify_on_complete: true,
      },
    });
    await service.completeResearchRequest({
      threadId: livingNarReq.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: {
        resolution_summary: 'SECRET_REUNION_HOST_DETAILS',
        linked_sources: [],
        send_email: true,
      },
    });
    assertRedactedEmail(ports.emailSender.sentEmails.at(-1)!, [
      'Family Reunion 2020',
      'family-reunion-2020',
      'SECRET_REUNION_HOST_DETAILS',
    ]);

    // 4. Deceased entity whose linked_sources references a living person
    const deceasedWithLivingLink = await service.createThread({
      entityType: 'place',
      entityId: 'plc_mill',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Who owns the mill lot today?',
        notify_on_complete: true,
      },
    });
    await service.completeResearchRequest({
      threadId: deceasedWithLivingLink.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: {
        resolution_summary: 'SECRET_LIVING_OWNER_FINDING',
        linked_sources: [{ id: 'per_living', title: 'Maya Alder', kind: 'person' }],
        send_email: true,
      },
    });
    assertRedactedEmail(ports.emailSender.sentEmails.at(-1)!, [
      'Cedar Creek Mill',
      'Maya Alder',
      'SECRET_LIVING_OWNER_FINDING',
    ]);

    // 5. Media linked to a living person (when stripLivingPortraits is false so thread can exist)
    const noStripConfig = parseKinloomConfig({
      ...SITE_CONFIG,
      privacy: { ...SITE_CONFIG.privacy, stripLivingPortraits: false },
    });
    const noStripService = new DiscussionService({
      repository: ports.repository,
      discussionStore: ports.discussionStore,
      emailSender: ports.emailSender,
      clock: ports.clock,
      siteConfig: noStripConfig,
      sessionSecret: TEST_SECRET,
      mode: 'private',
    });
    const livingMediaReq = await noStripService.createThread({
      entityType: 'media',
      entityId: 'med_living',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: {
          kind: 'media_region',
          media_id: 'med_living',
          x: 0.1,
          y: 0.1,
          w: 0.2,
          h: 0.2,
          revision_id: 1,
        },
        thread_kind: 'research_request',
        body_md: 'Who is in the background?',
        notify_on_complete: true,
      },
    });
    await noStripService.completeResearchRequest({
      threadId: livingMediaReq.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: {
        resolution_summary: 'SECRET_LIVING_MEDIA_FINDING',
        linked_sources: [],
        send_email: true,
      },
    });
    assertRedactedEmail(ports.emailSender.sentEmails.at(-1)!, [
      'Maya portrait private caption',
      'SECRET_LIVING_MEDIA_FINDING',
    ]);
  });

  it('verifies signed one-click opt-out tokens, supports secret rotation, rejects invalid tokens, and suppresses future emails', async () => {
    const { service, ports } = await seedFixtureArchive();
    const nowUnix = Math.floor(ports.clock.now().getTime() / 1000);

    // Valid token signed with previous secret still verifies during key rotation
    const rotatedToken = await signDiscussionOptOutToken({
      email: VIEWER_PRINCIPAL.email,
      canonicalOrigin: ORIGIN,
      issuedAtUnix: nowUnix,
      sessionSecret: PREV_SECRET,
    });
    const verifiedRotated = await verifyDiscussionOptOutToken({
      token: rotatedToken,
      expectedOrigin: ORIGIN,
      sessionSecret: TEST_SECRET,
      previousSessionSecret: PREV_SECRET,
      nowUnixSeconds: nowUnix + 60,
    });
    expect(verifiedRotated).toEqual({
      ok: true,
      claims: {
        canonicalOrigin: ORIGIN,
        email: VIEWER_PRINCIPAL.email,
        issuedAtUnix: nowUnix,
      },
    });

    // Reject tampered, malformed, wrong origin, future skew, expired tokens
    expect(
      await verifyDiscussionOptOutToken({
        token: `${rotatedToken.slice(0, -2)}AA`,
        expectedOrigin: ORIGIN,
        sessionSecret: TEST_SECRET,
        nowUnixSeconds: nowUnix,
      })
    ).toEqual({ ok: false, code: 'INVALID_SIGNATURE' });
    expect(
      await verifyDiscussionOptOutToken({
        token: 'not-a-valid-token',
        expectedOrigin: ORIGIN,
        sessionSecret: TEST_SECRET,
        nowUnixSeconds: nowUnix,
      })
    ).toEqual({ ok: false, code: 'MALFORMED_TOKEN' });
    expect(
      await verifyDiscussionOptOutToken({
        token: rotatedToken,
        expectedOrigin: 'https://evil.example.com',
        sessionSecret: TEST_SECRET,
        previousSessionSecret: PREV_SECRET,
        nowUnixSeconds: nowUnix,
      })
    ).toEqual({ ok: false, code: 'WRONG_ORIGIN' });
    expect(
      await verifyDiscussionOptOutToken({
        token: rotatedToken,
        expectedOrigin: ORIGIN,
        sessionSecret: TEST_SECRET,
        previousSessionSecret: PREV_SECRET,
        nowUnixSeconds: nowUnix - 600,
      })
    ).toEqual({ ok: false, code: 'FUTURE_SKEW' });
    expect(
      await verifyDiscussionOptOutToken({
        token: rotatedToken,
        expectedOrigin: ORIGIN,
        sessionSecret: TEST_SECRET,
        previousSessionSecret: PREV_SECRET,
        nowUnixSeconds: nowUnix + DISCUSSION_OPT_OUT_TOKEN_TTL_SECONDS + 10,
      })
    ).toEqual({ ok: false, code: 'EXPIRED' });

    // Apply opt-out via token -> suppresses future completion email
    const applied = await service.applyEmailOptOutToken({ token: rotatedToken, requestOrigin: ORIGIN });
    expect(applied).toEqual({ opted_out: true });
    expect(await service.getUserPreferences(VIEWER_PRINCIPAL)).toEqual({ research_email_opt_out: true });

    const req = await service.createThread({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Check probate records',
        notify_on_complete: true,
      },
    });
    const completed = await service.completeResearchRequest({
      threadId: req.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: { resolution_summary: 'Found probate file #12.', linked_sources: [], send_email: true },
    });
    expect(completed.email_sent).toBe(false);
    expect(completed.email_skipped_reason).toBe('user_opted_out');
    expect(ports.emailSender.sentEmails).toHaveLength(0);

    // Re-enable preferences via authenticated user preference toggle
    const toggled = await service.updateUserPreferences({
      principal: VIEWER_PRINCIPAL,
      researchEmailOptOut: false,
    });
    expect(toggled).toEqual({ research_email_opt_out: false });

    // Invalid token throws 400
    await expect(
      service.applyEmailOptOutToken({ token: 'tampered.token', requestOrigin: ORIGIN })
    ).rejects.toBeInstanceOf(KinloomHttpError);

    // Deep-link URL formatting check across all entity kinds (valid SPA routes, never /media/:id)
    expect(
      buildDiscussionThreadDeepLink({
        siteOrigin: ORIGIN,
        entityType: 'media',
        entityId: 'med_deceased',
        entitySlug: 'med_deceased',
        threadId: 'thr_123',
        isLivingLinked: false,
      })
    ).toBe(`${ORIGIN}/evidence?discussion=1&thread=thr_123`);
    expect(
      buildDiscussionThreadDeepLink({
        siteOrigin: ORIGIN,
        entityType: 'source',
        entityId: 'src_1910_census',
        entitySlug: 'src_1910_census',
        threadId: 'thr_123',
        isLivingLinked: false,
      })
    ).toBe(`${ORIGIN}/evidence?discussion=1&thread=thr_123`);
    expect(
      buildDiscussionThreadDeepLink({
        siteOrigin: ORIGIN,
        entityType: 'event',
        entityId: 'evt_deceased',
        entitySlug: 'evt_deceased',
        threadId: 'thr_123',
        isLivingLinked: false,
      })
    ).toBe(`${ORIGIN}/time?discussion=1&thread=thr_123`);
    expect(
      buildDiscussionThreadDeepLink({
        siteOrigin: ORIGIN,
        entityType: 'place',
        entityId: 'plc_mill',
        entitySlug: 'cedar-creek-mill',
        threadId: 'thr_123',
        isLivingLinked: false,
      })
    ).toBe(`${ORIGIN}/place/cedar-creek-mill?discussion=1&thread=thr_123`);
    expect(
      buildDiscussionThreadDeepLink({
        siteOrigin: ORIGIN,
        entityType: 'place',
        entityId: 'plc_mill',
        entitySlug: 'cedar-creek-mill',
        threadId: 'thr_123',
        isLivingLinked: true,
      })
    ).toBe(`${ORIGIN}/place/plc_mill?discussion=1&thread=thr_123`);
    expect(
      buildDiscussionThreadDeepLink({
        siteOrigin: ORIGIN,
        entityType: 'narrative',
        entityId: 'nar_1',
        entitySlug: 'arthur-alder',
        threadId: 'thr_123',
        isLivingLinked: false,
      })
    ).toBe(`${ORIGIN}/person/arthur-alder?discussion=1&thread=thr_123`);
    expect(
      buildDiscussionThreadDeepLink({
        siteOrigin: ORIGIN,
        entityType: 'narrative',
        entityId: 'nar_living',
        entitySlug: 'maya-alder-living',
        targetPersonId: 'per_living',
        threadId: 'thr_123',
        isLivingLinked: true,
      })
    ).toBe(`${ORIGIN}/person/per_living?discussion=1&thread=thr_123`);
    expect(
      buildDiscussionThreadDeepLink({
        siteOrigin: ORIGIN,
        entityType: 'narrative',
        entityId: 'nar_living',
        entitySlug: 'maya-alder-living',
        threadId: 'thr_123',
        isLivingLinked: true,
      })
    ).toBe(`${ORIGIN}/?discussion=1&thread=thr_123`);
    expect(
      buildDiscussionThreadDeepLink({
        siteOrigin: ORIGIN,
        entityType: 'narrative',
        entityId: 'nar_unlinked',
        entitySlug: 'nar_unlinked',
        threadId: 'thr_123',
        isLivingLinked: false,
      })
    ).toBe(`${ORIGIN}/?discussion=1&thread=thr_123`);
    expect(
      buildDiscussionThreadDeepLink({
        siteOrigin: ORIGIN,
        entityType: 'narrative',
        entityId: 'nar_1',
        entitySlug: 'nar_1',
        targetPersonId: 'per_deceased',
        threadId: 'thr_123',
        isLivingLinked: false,
      })
    ).toBe(`${ORIGIN}/person/per_deceased?discussion=1&thread=thr_123`);
    expect(asRevisionId(1)).toBe(1);
  });

  it('resolves narrative research queue slugs and completion email deep links to subject person routes or archive root', async () => {
    const { service, ports } = await seedFixtureArchive();

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: {
        author_id: ADMIN_PRINCIPAL.email,
        author_name: ADMIN_PRINCIPAL.display_name,
        author_type: 'human',
      },
      nowIso: '2026-06-02T12:00:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_deceased_subject',
          expected_parent_revision_id: null,
          summary: 'Seed deceased narrative with subject_person_id',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_deceased_subject',
            slug: 'arthur-mill-story',
            title: 'Arthur and the Timber Mill',
            body_md: 'How Arthur built Cedar Creek Mill.',
            subject_person_id: 'per_deceased',
            person_ids: ['per_deceased'],
            place_ids: ['plc_mill'],
            event_ids: [],
            source_ids: [],
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_deceased_person_ids',
          expected_parent_revision_id: null,
          summary: 'Seed deceased narrative linked via person_ids only',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_deceased_person_ids',
            slug: 'mill-ledger-notes',
            title: 'Mill Ledger Notes',
            body_md: 'Notes from the 1908 timber ledger.',
            person_ids: ['per_deceased'],
            place_ids: [],
            event_ids: [],
            source_ids: [],
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_unlinked',
          expected_parent_revision_id: null,
          summary: 'Seed personless narrative',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_unlinked',
            slug: 'orphan-chronicle',
            title: 'Orphan Chronicle',
            body_md: 'A general valley history without linked people.',
            person_ids: [],
            place_ids: ['plc_mill'],
            event_ids: [],
            source_ids: [],
          },
        },
      ],
    });

    const deceasedSubjectThread = await service.createThread({
      entityType: 'narrative',
      entityId: 'nar_deceased_subject',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Which county recorded the mill deed?',
        notify_on_complete: true,
      },
    });
    const deceasedPersonIdsThread = await service.createThread({
      entityType: 'narrative',
      entityId: 'nar_deceased_person_ids',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Is the original 1908 ledger preserved?',
        notify_on_complete: true,
      },
    });
    const livingThread = await service.createThread({
      entityType: 'narrative',
      entityId: 'nar_living',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Which month was the reunion held?',
        notify_on_complete: true,
      },
    });
    const unlinkedThread = await service.createThread({
      entityType: 'narrative',
      entityId: 'nar_unlinked',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Who compiled this valley chronicle?',
        notify_on_complete: true,
      },
    });

    const queue = await service.listResearchRequests({ principal: EDITOR_PRINCIPAL });
    const byId = new Map(queue.items.map((item) => [item.thread_id, item]));

    expect(byId.get(deceasedSubjectThread.thread_id)).toMatchObject({
      entity_type: 'narrative',
      entity_id: 'nar_deceased_subject',
      entity_title: 'Arthur and the Timber Mill',
      entity_slug: 'arthur-alder',
      is_living_linked: false,
    });
    expect(byId.get(deceasedPersonIdsThread.thread_id)).toMatchObject({
      entity_type: 'narrative',
      entity_id: 'nar_deceased_person_ids',
      entity_title: 'Mill Ledger Notes',
      entity_slug: 'arthur-alder',
      is_living_linked: false,
    });
    expect(byId.get(livingThread.thread_id)).toMatchObject({
      entity_type: 'narrative',
      entity_id: 'nar_living',
      entity_title: 'Family Reunion 2020',
      entity_slug: 'per_living',
      is_living_linked: true,
    });
    expect(byId.get(unlinkedThread.thread_id)).toMatchObject({
      entity_type: 'narrative',
      entity_id: 'nar_unlinked',
      entity_title: 'Orphan Chronicle',
      entity_slug: 'nar_unlinked',
      is_living_linked: false,
    });

    await service.completeResearchRequest({
      threadId: deceasedSubjectThread.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: {
        resolution_summary: 'Recorded in Linn County deed book 14.',
        linked_sources: [],
        send_email: true,
      },
    });
    const deceasedEmail = ports.emailSender.sentEmails.at(-1)!;
    expect(deceasedEmail.text).toContain(
      `${ORIGIN}/person/arthur-alder?discussion=1&thread=${deceasedSubjectThread.thread_id}`
    );
    expect(deceasedEmail.text).not.toContain('arthur-mill-story');

    await service.completeResearchRequest({
      threadId: livingThread.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: { resolution_summary: 'Held in August 2020.', linked_sources: [], send_email: true },
    });
    const livingEmail = ports.emailSender.sentEmails.at(-1)!;
    expect(livingEmail.text).toContain(
      `${ORIGIN}/person/per_living?discussion=1&thread=${livingThread.thread_id}`
    );
    expect(livingEmail.text).not.toContain('maya-alder-living');
    expect(livingEmail.text).not.toContain('family-reunion-2020');
    expect(livingEmail.text).not.toContain('nar_living');

    await service.completeResearchRequest({
      threadId: unlinkedThread.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: {
        resolution_summary: 'Compiled by the local historical society.',
        linked_sources: [],
        send_email: true,
      },
    });
    const unlinkedEmail = ports.emailSender.sentEmails.at(-1)!;
    expect(unlinkedEmail.text).toContain(`${ORIGIN}/?discussion=1&thread=${unlinkedThread.thread_id}`);
    expect(unlinkedEmail.text).not.toContain('/person/nar_unlinked');
    expect(unlinkedEmail.text).not.toContain('orphan-chronicle');

    // Following /person/arthur-alder?discussion=1&thread=<narThreadId> calls listDiscussions('person', 'per_deceased')
    // and MUST return narrative threads linked to per_deceased alongside entity_revisions while hiding living-linked narratives from anonymous public callers.
    const personDiscussions = await service.listEntityDiscussions({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
    });
    const personThreadIds = personDiscussions.threads.map((t) => t.thread_id);
    expect(personThreadIds).toContain(deceasedSubjectThread.thread_id);
    expect(personThreadIds).toContain(deceasedPersonIdsThread.thread_id);
    expect(personThreadIds).not.toContain(unlinkedThread.thread_id);
    expect(personDiscussions.entity_revisions?.['narrative.nar_deceased_subject']).toBeGreaterThanOrEqual(1);

    // Living-linked narrative mentioning BOTH per_deceased and per_living: hidden from anonymous public callers,
    // visible to signed-in members, and completion email uses opaque per_deceased ID (never slug).
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: {
        author_id: ADMIN_PRINCIPAL.email,
        author_name: ADMIN_PRINCIPAL.display_name,
        author_type: 'human',
      },
      nowIso: '2026-06-02T12:15:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_mixed_living',
          expected_parent_revision_id: null,
          summary: 'Seed mixed deceased+living narrative',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_mixed_living',
            slug: 'mixed-living-story',
            title: 'Mixed Family Letter',
            body_md: 'Mentions both deceased ancestor and living descendant.',
            subject_person_id: 'per_deceased',
            person_ids: ['per_deceased', 'per_living'],
            place_ids: [],
            event_ids: [],
            source_ids: [],
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_deleted_subject_only',
          expected_parent_revision_id: null,
          summary: 'Seed narrative pointing at missing subject person',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_deleted_subject_only',
            slug: 'missing-subject-story',
            title: 'Missing Subject Chronicle',
            body_md: 'Subject person was removed.',
            subject_person_id: 'per_missing_removed',
            person_ids: ['per_missing_removed'],
            place_ids: [],
            event_ids: [],
            source_ids: [],
          },
        },
      ],
    });
    const mixedThread = await service.createThread({
      entityType: 'narrative',
      entityId: 'nar_mixed_living',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Verify letter date.',
        notify_on_complete: true,
      },
    });
    const missingSubjectThread = await service.createThread({
      entityType: 'narrative',
      entityId: 'nar_deleted_subject_only',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Verify chronicle origin.',
        notify_on_complete: true,
      },
    });

    const publicService = new DiscussionService({
      repository: ports.repository,
      discussionStore: ports.discussionStore,
      emailSender: ports.emailSender,
      clock: ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
      mode: 'public',
    });
    const publicPersonDiscussions = await publicService.listEntityDiscussions({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: { kind: 'anonymous' },
    });
    expect(publicPersonDiscussions.threads.map((t) => t.thread_id)).toContain(
      deceasedSubjectThread.thread_id
    );
    expect(publicPersonDiscussions.threads.map((t) => t.thread_id)).not.toContain(mixedThread.thread_id);

    const memberPersonDiscussions = await publicService.listEntityDiscussions({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
    });
    expect(memberPersonDiscussions.threads.map((t) => t.thread_id)).toContain(mixedThread.thread_id);

    await service.completeResearchRequest({
      threadId: mixedThread.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: { resolution_summary: 'Verified privately.', linked_sources: [], send_email: true },
    });
    const mixedEmail = ports.emailSender.sentEmails.at(-1)!;
    expect(mixedEmail.text).toContain(
      `${ORIGIN}/person/per_deceased?discussion=1&thread=${mixedThread.thread_id}`
    );
    expect(mixedEmail.text).not.toContain('arthur-alder');
    expect(mixedEmail.text).not.toContain('maya-alder-living');

    await service.completeResearchRequest({
      threadId: missingSubjectThread.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: { resolution_summary: 'Archived safely.', linked_sources: [], send_email: true },
    });
    const missingSubjectEmail = ports.emailSender.sentEmails.at(-1)!;
    expect(missingSubjectEmail.text).toContain(
      `${ORIGIN}/?discussion=1&thread=${missingSubjectThread.thread_id}`
    );
    expect(missingSubjectEmail.text).not.toContain('missing-subject-story');
  });

  it('covers entity display metadata, malformed living fail-closed checks, error paths, email edge cases, and InMemoryDiscussionStore edges', async () => {
    const { service, ports } = await seedFixtureArchive();

    // Long opening comment (>400 chars) + queue metadata across event, media, source, place, narrative
    const longBody = 'A'.repeat(450);
    for (const [entityType, entityId] of [
      ['event', 'evt_deceased'],
      ['media', 'med_deceased'],
      ['source', 'src_1910_census'],
      ['place', 'plc_mill'],
      ['narrative', 'nar_living'],
    ] as const) {
      await service.createThread({
        entityType,
        entityId,
        principal: VIEWER_PRINCIPAL,
        input: {
          anchor: { kind: 'whole_entity', revision_id: 1 },
          thread_kind: 'research_request',
          body_md: entityType === 'source' ? longBody : `Question about ${entityType}`,
          notify_on_complete: entityType !== 'event',
        },
      });
    }

    const allQueue = await service.listResearchRequests({ principal: EDITOR_PRINCIPAL });
    expect(allQueue.counts.all).toBe(5);
    expect(allQueue.counts.open).toBe(5);
    const sourceItem = allQueue.items.find((i) => i.entity_type === 'source')!;
    expect(sourceItem.opening_comment_preview.length).toBe(400);
    expect(sourceItem.opening_comment_preview.endsWith('...')).toBe(true);
    expect(allQueue.items.find((i) => i.entity_type === 'event')!.entity_title).toBe('Mill Opening');
    expect(allQueue.items.find((i) => i.entity_type === 'media')!.entity_title).toBe(
      'Arthur at the mill, 1908'
    );
    expect(allQueue.items.find((i) => i.entity_type === 'place')!.entity_title).toBe(
      'Cedar Creek Mill, Oregon'
    );

    // Skip reasons: send_email=false, notify_on_complete=false, unconfigured emailSender
    const eventItem = allQueue.items.find((i) => i.entity_type === 'event')!;
    const disabledByReq = await service.completeResearchRequest({
      threadId: sourceItem.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: { resolution_summary: 'Checked census.', linked_sources: [], send_email: false },
    });
    expect(disabledByReq.email_sent).toBe(false);
    expect(disabledByReq.email_skipped_reason).toBe('disabled_by_request');

    const requesterDisabled = await service.completeResearchRequest({
      threadId: eventItem.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: { resolution_summary: 'Checked mill date.', linked_sources: [], send_email: true },
    });
    expect(requesterDisabled.email_sent).toBe(false);
    expect(requesterDisabled.email_skipped_reason).toBe('requester_disabled_notifications');

    const unconfiguredEmailService = new DiscussionService({
      repository: ports.repository,
      discussionStore: ports.discussionStore,
      emailSender: { configured: false, async sendMagicLink() {} },
      clock: ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
    });
    const mediaItem = allQueue.items.find((i) => i.entity_type === 'media')!;
    const unconfRes = await unconfiguredEmailService.completeResearchRequest({
      threadId: mediaItem.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: { resolution_summary: 'Verified photo year.', linked_sources: [], send_email: true },
    });
    expect(unconfRes.email_sent).toBe(false);
    expect(unconfRes.email_skipped_reason).toBe('email_sender_unconfigured');

    // Error paths: missing entity, living media, auth failures, missing thread/comment, non-research claim/complete
    await expect(
      service.listEntityDiscussions({
        entityType: 'person',
        entityId: 'per_missing',
        principal: VIEWER_PRINCIPAL,
      })
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.listEntityDiscussions({
        entityType: 'media',
        entityId: 'med_living',
        principal: VIEWER_PRINCIPAL,
      })
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.createThread({
        entityType: 'person',
        entityId: 'per_missing',
        principal: VIEWER_PRINCIPAL,
        input: {
          anchor: { kind: 'whole_entity', revision_id: 1 },
          thread_kind: 'comment',
          body_md: 'x',
          notify_on_complete: false,
        },
      })
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.createThread({
        entityType: 'media',
        entityId: 'med_living',
        principal: VIEWER_PRINCIPAL,
        input: {
          anchor: { kind: 'whole_entity', revision_id: 1 },
          thread_kind: 'comment',
          body_md: 'x',
          notify_on_complete: false,
        },
      })
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.createThread({
        entityType: 'person',
        entityId: 'per_deceased',
        principal: { kind: 'anonymous' },
        input: {
          anchor: { kind: 'whole_entity', revision_id: 1 },
          thread_kind: 'comment',
          body_md: 'x',
          notify_on_complete: false,
        },
      })
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      service.addReply({
        threadId: 'thr_missing',
        principal: VIEWER_PRINCIPAL,
        input: { body_md: 'No thread' },
      })
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.deleteComment({ commentId: 'cmt_missing', principal: ADMIN_PRINCIPAL })
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.claimResearchRequest({ threadId: 'thr_missing', principal: EDITOR_PRINCIPAL })
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.completeResearchRequest({
        threadId: 'thr_missing',
        principal: EDITOR_PRINCIPAL,
        requestOrigin: ORIGIN,
        input: { resolution_summary: 'x', linked_sources: [], send_email: false },
      })
    ).rejects.toMatchObject({ status: 404 });

    const commentThread = await service.createThread({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'comment',
        body_md: 'Plain margin note',
        notify_on_complete: false,
      },
    });
    await expect(
      service.claimResearchRequest({ threadId: commentThread.thread_id, principal: EDITOR_PRINCIPAL })
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.completeResearchRequest({
        threadId: commentThread.thread_id,
        principal: EDITOR_PRINCIPAL,
        requestOrigin: ORIGIN,
        input: { resolution_summary: 'x', linked_sources: [], send_email: false },
      })
    ).rejects.toMatchObject({ status: 400 });

    // Living-linked check on media_region anchor referencing living media & linked_sources media
    expect(
      await service.isEntityLivingLinked({
        entityType: 'place',
        entityId: 'plc_mill',
        anchor: {
          kind: 'media_region',
          media_id: 'med_living',
          x: 0.1,
          y: 0.1,
          w: 0.2,
          h: 0.2,
          revision_id: 1,
        },
      })
    ).toBe(true);
    expect(
      await service.isEntityLivingLinked({
        entityType: 'place',
        entityId: 'plc_mill',
        linkedSources: [{ id: 'med_living', title: 'Living photo', kind: 'media' }],
      })
    ).toBe(true);

    // Email rendering edge cases (public mode, living & non-living, empty fallbacks, origin validation)
    const publicNonLivingEmail = renderResearchCompletionEmail({
      siteOrigin: ORIGIN,
      siteTitle: '',
      archiveMode: 'public',
      recipientName: null,
      researcherName: '',
      entityType: 'place',
      entityId: 'plc_mill',
      entitySlug: 'cedar-creek-mill',
      entityTitle: 'Cedar Creek Mill',
      threadId: 'thr_pub_1',
      anchor: { kind: 'whole_entity', revision_id: 1 },
      resolutionSummary: 'Public finding.',
      linkedSources: [],
      isLivingLinked: false,
      unsubscribeUrl: buildDiscussionOptOutUrl(ORIGIN, 'tok'),
    });
    expect(publicNonLivingEmail.subject).toContain('Family Archive');
    expect(publicNonLivingEmail.text).not.toContain('private family archive');

    const publicLivingEmail = renderResearchCompletionEmail({
      siteOrigin: ORIGIN,
      siteTitle: 'Alder Archive',
      archiveMode: 'public',
      researcherName: 'Thomas Alder',
      entityType: 'person',
      entityId: 'per_living',
      entitySlug: 'maya-alder-living',
      entityTitle: 'Maya Alder',
      threadId: 'thr_pub_2',
      anchor: { kind: 'whole_entity', revision_id: 1 },
      resolutionSummary: 'Hidden finding',
      linkedSources: [],
      isLivingLinked: true,
      unsubscribeUrl: buildDiscussionOptOutUrl(ORIGIN, 'tok'),
    });
    expect(publicLivingEmail.text).not.toContain('Hidden finding');
    expect(publicLivingEmail.text).not.toContain('private family archive');

    expect(() =>
      buildDiscussionThreadDeepLink({
        siteOrigin: 'ftp://archive.example.com',
        entityType: 'person',
        entityId: 'per_1',
        entitySlug: 'p',
        threadId: 'thr_1',
        isLivingLinked: false,
      })
    ).toThrow(/HTTP or HTTPS/);
    expect(() => buildDiscussionOptOutUrl('not-a-url', 'tok')).toThrow(/Invalid archive origin URL/);

    expect(
      await verifyDiscussionOptOutToken({
        token: 'a.b',
        expectedOrigin: ORIGIN,
        sessionSecret: TEST_SECRET,
        nowUnixSeconds: 1000,
      })
    ).toEqual({ ok: false, code: 'MALFORMED_TOKEN' });

    // InMemoryDiscussionStore edge paths
    const rawStore = new InMemoryDiscussionStore();
    await expect(
      rawStore.insertComment({
        comment_id: 'c1',
        thread_id: 'missing',
        author_id: 'a@example.com',
        author_key: 'usr_123456789012345678901234',
        author_name: 'A',
        author_role: 'viewer',
        body_md: 'hi',
        is_resolution: false,
        created_at: '2026-06-01T00:00:00Z',
      })
    ).rejects.toThrow(/does not exist/);
    expect(await rawStore.softDeleteComment('missing', '2026-06-01T00:00:00Z')).toEqual({
      deleted: false,
      threadDeleted: false,
    });
    expect(
      await rawStore.claimResearchRequest({
        thread_id: 'missing',
        claimed_by_email: 'a@example.com',
        claimed_by_name: 'A',
        updated_at: '2026-06-01T00:00:00Z',
      })
    ).toBeNull();
    expect(
      await rawStore.completeResearchRequest({
        thread_id: 'missing',
        resolution_summary: 'x',
        linked_sources: [],
        resolution_comment: {
          comment_id: 'c2',
          thread_id: 'missing',
          author_id: 'a@example.com',
          author_key: 'usr_123456789012345678901234',
          author_name: 'A',
          author_role: 'editor',
          body_md: 'x',
          is_resolution: true,
          created_at: '2026-06-01T00:00:00Z',
        },
        completed_at: '2026-06-01T00:00:00Z',
      })
    ).toBeNull();
    expect(
      await rawStore.recordCompletionEmailSent({
        thread_id: 'missing',
        sent_at: '2026-06-01T00:00:00Z',
        email_id: null,
      })
    ).toBe(false);
  });

  it('binds sub-entity revisions for narrative, timeline, and media_region anchors, returns entity_revisions, and preserves opt-out on upsertUser', async () => {
    const h = await seedFixtureArchive();

    // Update nar_living so its current_revision_id is distinct from per_deceased's revision
    const narRow = await h.ports.repository.getEntity('narrative', 'nar_living');
    expect(narRow).not.toBeNull();
    if (!narRow || !('data' in narRow)) {
      throw new Error('Expected narrative entity row');
    }
    const updatedNar = await h.ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@example.org', author_name: 'Alex Steward', author_type: 'human' },
      nowIso: h.ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'narrative',
          entity_id: 'nar_living',
          slug: 'family-reunion-2020',
          action: 'update',
          expected_parent_revision_id: narRow.current_revision_id,
          summary: 'Expand narrative text',
          has_primary_source: true,
          before_json: narRow.data,
          after_json: {
            ...narRow.data,
            body_md: 'Updated biography text for archive test.',
          },
        },
      ],
    });
    expect(updatedNar.kind).toBe('committed');
    const updatedNarRow = await h.ports.repository.getEntity('narrative', 'nar_living');
    const narRevId = updatedNarRow!.current_revision_id;
    const evRow = await h.ports.repository.getEntity('event', 'evt_deceased');
    const mediaRow = await h.ports.repository.getEntity('media', 'med_deceased');

    const narThread = await h.service.createThread({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: {
          kind: 'text_quote',
          field: 'narrative.nar_living',
          exact: 'Updated biography',
          prefix: '',
          suffix: ' text',
          revision_id: 1,
        },
        thread_kind: 'comment',
        body_md: 'Narrative quote note',
        notify_on_complete: false,
      },
    });
    expect(narThread.revision_id).toBe(narRevId);
    expect(narThread.anchor.revision_id).toBe(narRevId);

    const narThread2 = await h.service.createThread({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: {
          kind: 'text_quote',
          field: 'narrative.nar_living',
          exact: 'archive test',
          prefix: 'for ',
          suffix: '.',
          revision_id: 1,
        },
        thread_kind: 'comment',
        body_md: 'Second thread on same narrative (tests deduped sub-entity lookup)',
        notify_on_complete: false,
      },
    });
    expect(narThread2.revision_id).toBe(narRevId);

    const evThread = await h.service.createThread({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: {
          kind: 'text_quote',
          field: 'timeline.evt_deceased',
          exact: 'Deceased event',
          prefix: '',
          suffix: '',
          revision_id: 1,
        },
        thread_kind: 'comment',
        body_md: 'Timeline quote note',
        notify_on_complete: false,
      },
    });
    expect(evThread.revision_id).toBe(evRow!.current_revision_id);

    const photoThread = await h.service.createThread({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: {
          kind: 'media_region',
          media_id: 'med_deceased',
          x: 0.1,
          y: 0.1,
          w: 0.4,
          h: 0.4,
          revision_id: 1,
        },
        thread_kind: 'comment',
        body_md: 'Photo region note',
        notify_on_complete: false,
      },
    });
    expect(photoThread.revision_id).toBe(mediaRow!.current_revision_id);

    const listed = await h.service.listEntityDiscussions({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
    });
    expect(listed.current_revision_id).toBe(narRevId);
    expect(listed.entity_revisions).toEqual({
      'narrative.nar_living': narRevId,
      'timeline.evt_deceased': evRow!.current_revision_id,
      'media.med_deceased': mediaRow!.current_revision_id,
    });

    // Verify upsertUser preserves research_email_opt_out when omitted (matching D1)
    await h.service.updateUserPreferences({ principal: VIEWER_PRINCIPAL, researchEmailOptOut: true });
    await h.ports.repository.upsertUser({
      email: VIEWER_PRINCIPAL.email,
      display_name: 'Viewer Re-logged In',
      role: 'viewer',
      added_by: ADMIN_PRINCIPAL.email,
      added_at: h.ports.clock.nowIso(),
      last_login_at: h.ports.clock.nowIso(),
    });
    const prefsAfterRelogin = await h.service.getUserPreferences(VIEWER_PRINCIPAL);
    expect(prefsAfterRelogin.research_email_opt_out).toBe(true);

    // Fallback path when repository does not implement setUserResearchEmailOptOut
    const { setUserResearchEmailOptOut: _omit, ...repoWithoutOptOut } = h.ports.repository;
    const fallbackService = new DiscussionService({
      repository: repoWithoutOptOut,
      discussionStore: h.ports.discussionStore,
      emailSender: {
        adapterKind: 'unconfigured',
        configured: false,
        sendMagicLink: async () => {},
      },
      clock: h.ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
      mode: 'public',
    });
    await fallbackService.updateUserPreferences({
      principal: VIEWER_PRINCIPAL,
      researchEmailOptOut: false,
    });
    expect((await fallbackService.getUserPreferences(VIEWER_PRINCIPAL)).research_email_opt_out).toBe(false);

    const signedToken = await signDiscussionOptOutToken({
      email: VIEWER_PRINCIPAL.email,
      canonicalOrigin: ORIGIN,
      issuedAtUnix: Math.floor(h.ports.clock.now().getTime() / 1000),
      sessionSecret: TEST_SECRET,
    });
    await fallbackService.applyEmailOptOutToken({ token: signedToken, requestOrigin: ORIGIN });
    expect((await fallbackService.getUserPreferences(VIEWER_PRINCIPAL)).research_email_opt_out).toBe(true);

    // Public anonymous living-linked entity returns 404 fail-closed
    await expect(
      fallbackService.listEntityDiscussions({
        entityType: 'person',
        entityId: 'per_living',
        principal: { kind: 'anonymous' },
      })
    ).rejects.toThrow(KinloomHttpError);

    // Direct thread on narrative entity itself and missing sub-entity fallback
    const directNar = await h.service.createThread({
      entityType: 'narrative',
      entityId: 'nar_living',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: {
          kind: 'text_quote',
          field: 'narrative.nar_living',
          exact: 'Updated biography',
          prefix: '',
          suffix: '',
          revision_id: 9999,
        },
        thread_kind: 'comment',
        body_md: 'Direct narrative comment',
        notify_on_complete: false,
      },
    });
    expect(directNar.revision_id).toBe(narRevId);

    const unconfiguredReq = await fallbackService.createThread({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: ADMIN_PRINCIPAL,
      input: {
        anchor: {
          kind: 'text_quote',
          field: 'narrative.missing_nar_id',
          exact: 'Missing narrative quote',
          prefix: '',
          suffix: '',
          revision_id: 9999,
        },
        thread_kind: 'research_request',
        body_md: 'Check unconfigured email sender skip reason',
        notify_on_complete: true,
      },
    });
    const completedUnconfigured = await fallbackService.completeResearchRequest({
      threadId: unconfiguredReq.thread_id,
      principal: ADMIN_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: {
        resolution_summary: 'Resolved without email sender configured.',
        linked_sources: [],
        send_email: true,
      },
    });
    expect(completedUnconfigured.email_sent).toBe(false);
    expect(completedUnconfigured.email_skipped_reason).toBe('email_sender_unconfigured');

    // Completing a non-research comment thread throws 400; claiming an already-answered request throws 409; send_email=false skips email
    await expect(
      h.service.completeResearchRequest({
        threadId: narThread.thread_id,
        principal: ADMIN_PRINCIPAL,
        requestOrigin: ORIGIN,
        input: { resolution_summary: 'Invalid target', linked_sources: [], send_email: false },
      })
    ).rejects.toThrow(KinloomHttpError);

    await expect(
      h.service.claimResearchRequest({
        threadId: unconfiguredReq.thread_id,
        principal: ADMIN_PRINCIPAL,
      })
    ).rejects.toThrow(KinloomHttpError);

    const silentReq = await h.service.createThread({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'No email requested',
        notify_on_complete: false,
      },
    });
    const completedSilent = await h.service.completeResearchRequest({
      threadId: silentReq.thread_id,
      principal: ADMIN_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: { resolution_summary: 'Answered silently.', linked_sources: [], send_email: false },
    });
    expect(completedSilent.email_sent).toBe(false);

    // Additional guard/error paths: missing thread/comment 404, non-research claim 400, idempotent & competing claim 409, status filter counts
    await expect(
      h.service.addReply({
        threadId: 'thr_nonexistent',
        principal: VIEWER_PRINCIPAL,
        input: { body_md: 'Reply to missing' },
      })
    ).rejects.toThrow(KinloomHttpError);
    await expect(
      h.service.deleteComment({ commentId: 'cmt_nonexistent', principal: ADMIN_PRINCIPAL })
    ).rejects.toThrow(KinloomHttpError);
    await expect(
      h.service.claimResearchRequest({ threadId: 'thr_nonexistent', principal: EDITOR_PRINCIPAL })
    ).rejects.toThrow(KinloomHttpError);
    await expect(
      h.service.claimResearchRequest({ threadId: narThread.thread_id, principal: EDITOR_PRINCIPAL })
    ).rejects.toThrow(KinloomHttpError);
    await expect(
      h.service.completeResearchRequest({
        threadId: 'thr_nonexistent',
        principal: EDITOR_PRINCIPAL,
        requestOrigin: ORIGIN,
        input: { resolution_summary: 'Missing', linked_sources: [], send_email: false },
      })
    ).rejects.toThrow(KinloomHttpError);

    const openReq = await h.service.createThread({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Verify claim idempotency and conflict',
        notify_on_complete: false,
      },
    });
    const claimedOnce = await h.service.claimResearchRequest({
      threadId: openReq.thread_id,
      principal: EDITOR_PRINCIPAL,
    });
    expect(claimedOnce.status).toBe('in_progress');
    // Same researcher claiming again is idempotent
    const claimedAgain = await h.service.claimResearchRequest({
      threadId: openReq.thread_id,
      principal: EDITOR_PRINCIPAL,
    });
    expect(claimedAgain.status).toBe('in_progress');
    // Different researcher claiming throws 409 ALREADY_CLAIMED
    await expect(
      h.service.claimResearchRequest({ threadId: openReq.thread_id, principal: ADMIN_PRINCIPAL })
    ).rejects.toThrow(KinloomHttpError);

    const queueInProgress = await h.service.listResearchRequests({
      status: 'in_progress',
      principal: EDITOR_PRINCIPAL,
    });
    expect(queueInProgress.counts.in_progress).toBeGreaterThanOrEqual(1);
    expect(queueInProgress.counts.answered).toBeGreaterThanOrEqual(1);
    expect(queueInProgress.items.every((item) => item.status === 'in_progress')).toBe(true);

    // Living-link checks across media_region anchor, linked person/media/source, place, source, and events
    expect(
      await h.service.isEntityLivingLinked({
        entityType: 'person',
        entityId: 'per_deceased',
        anchor: {
          kind: 'media_region',
          media_id: 'med_living',
          x: 0.1,
          y: 0.1,
          w: 0.3,
          h: 0.3,
          revision_id: 1,
        },
      })
    ).toBe(true);
    expect(
      await h.service.isEntityLivingLinked({
        entityType: 'person',
        entityId: 'per_deceased',
        linkedSources: [{ id: 'per_living', title: 'Living person', kind: 'person' }],
      })
    ).toBe(true);
    expect(
      await h.service.isEntityLivingLinked({
        entityType: 'person',
        entityId: 'per_deceased',
        linkedSources: [{ id: 'med_living', title: 'Living media', kind: 'media' }],
      })
    ).toBe(true);
    expect(
      await h.service.isEntityLivingLinked({
        entityType: 'person',
        entityId: 'per_deceased',
        linkedSources: [{ id: 'src_1910_census', title: '1910 Census', kind: 'source' }],
      })
    ).toBe(false);
    expect(await h.service.isEntityLivingLinked({ entityType: 'place', entityId: 'plc_mill' })).toBe(false);
    expect(await h.service.isEntityLivingLinked({ entityType: 'source', entityId: 'src_1910_census' })).toBe(
      false
    );
    expect(await h.service.isEntityLivingLinked({ entityType: 'event', entityId: 'evt_living' })).toBe(true);
    expect(await h.service.isEntityLivingLinked({ entityType: 'event', entityId: 'evt_deceased' })).toBe(
      false
    );
    expect(await h.service.isEntityLivingLinked({ entityType: 'media', entityId: 'med_living' })).toBe(true);
    expect(await h.service.isEntityLivingLinked({ entityType: 'media', entityId: 'med_deceased' })).toBe(
      false
    );
    // Non-living person in linkedSources exercises source.kind === 'person' branch; media self-anchor exercises media_id === entityId branch
    expect(
      await h.service.isEntityLivingLinked({
        entityType: 'person',
        entityId: 'per_deceased',
        linkedSources: [
          { id: 'per_deceased', title: 'Deceased person', kind: 'person' },
          { id: 'med_deceased', title: 'Deceased media', kind: 'media' },
        ],
      })
    ).toBe(false);
    expect(
      await h.service.isEntityLivingLinked({
        entityType: 'media',
        entityId: 'med_deceased',
        anchor: {
          kind: 'media_region',
          media_id: 'med_deceased',
          x: 0.1,
          y: 0.1,
          w: 0.2,
          h: 0.2,
          revision_id: 1,
        },
      })
    ).toBe(false);
    // Invite viewer cannot create/reply/preferences; viewer cannot list/claim/complete research queue
    await expect(h.service.getUserPreferences(INVITE_PRINCIPAL)).rejects.toThrow(KinloomHttpError);
    await expect(h.service.listResearchRequests({ principal: VIEWER_PRINCIPAL })).rejects.toThrow(
      KinloomHttpError
    );
    await expect(
      h.service.addReply({
        threadId: narThread.thread_id,
        principal: INVITE_PRINCIPAL,
        input: { body_md: 'Blocked guest reply' },
      })
    ).rejects.toThrow(KinloomHttpError);
  });

  it('enforces Eval 1 living-link completeness, dotted narrative anchors, public/stripLivingPortraits filtering, revoked-user skip, atomic claim/reply races, and pre-send lock determinism', async () => {
    const { service, ports } = await seedFixtureArchive();

    // Seed additional living-referenced place, source, deceased narrative, and soft-deleted living person/media
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: {
        author_id: ADMIN_PRINCIPAL.email,
        author_name: ADMIN_PRINCIPAL.display_name,
        author_type: 'human',
      },
      nowIso: '2026-06-02T12:00:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_deceased',
          expected_parent_revision_id: null,
          summary: 'Seed deceased narrative',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_deceased',
            slug: 'mill-history',
            title: 'Mill History',
            body_md: 'Historical mill construction notes.',
            subject_person_id: 'per_deceased',
            person_ids: ['per_deceased'],
            place_ids: ['plc_mill'],
            event_ids: ['evt_deceased'],
            source_ids: ['src_1910_census'],
          },
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'plc_living_home',
          expected_parent_revision_id: null,
          summary: 'Seed place referencing living person',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'plc_living_home',
            slug: 'modern-residence',
            name: 'Modern Residence',
            full_name: 'Modern Residence, Oregon',
            place_type: 'address',
            parent_id: null,
            person_id: 'per_living',
          },
        },
        {
          action: 'create',
          entity_type: 'source',
          entity_id: 'src_living_doc',
          expected_parent_revision_id: null,
          summary: 'Seed source referencing living person',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'src_living_doc',
            citation: 'Private correspondence 2024',
            source_type: 'letter',
            person_ids: ['per_living'],
          },
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_soft_deleted_living',
          expected_parent_revision_id: null,
          summary: 'Seed person living by cutoff',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'per_soft_deleted_living',
            slug: 'deleted-living-person',
            full_name: 'Jordan Alder',
            given_name: 'Jordan',
            surname: 'Alder',
            is_living: false,
            birth_edtf: '1995-04-10',
            death_edtf: '',
          },
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_soft_deleted_living',
          expected_parent_revision_id: null,
          summary: 'Seed media for soft-deleted living person',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'med_soft_deleted_living',
            kind: 'family_photo',
            person_ids: ['per_soft_deleted_living'],
            file: '/media/jordan-1999.jpg',
            caption: 'Jordan childhood photo',
          },
        },
      ],
    });

    // Soft-delete per_soft_deleted_living and med_soft_deleted_living
    const deletedPersonRow = await ports.repository.getEntity('person', 'per_soft_deleted_living');
    const deletedMediaRow = await ports.repository.getEntity('media', 'med_soft_deleted_living');
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: {
        author_id: ADMIN_PRINCIPAL.email,
        author_name: ADMIN_PRINCIPAL.display_name,
        author_type: 'human',
      },
      nowIso: '2026-06-03T12:00:00.000Z',
      operations: [
        {
          action: 'delete',
          entity_type: 'person',
          entity_id: 'per_soft_deleted_living',
          expected_parent_revision_id: deletedPersonRow!.current_revision_id,
          summary: 'Soft-delete living person',
          has_primary_source: true,
          before_json: 'data' in deletedPersonRow! ? deletedPersonRow.data : null,
          after_json: null,
          soft_delete: true,
        },
        {
          action: 'delete',
          entity_type: 'media',
          entity_id: 'med_soft_deleted_living',
          expected_parent_revision_id: deletedMediaRow!.current_revision_id,
          summary: 'Soft-delete living media',
          has_primary_source: true,
          before_json: 'data' in deletedMediaRow! ? deletedMediaRow.data : null,
          after_json: null,
          soft_delete: true,
        },
      ],
    });

    // Defect 1: cross-entity text_quote anchors (narrative.<id>.sub, timeline.<id>), untyped/place/source linked_sources, soft-deleted & missing fail-closed
    expect(
      await service.isEntityLivingLinked({
        entityType: 'person',
        entityId: 'per_deceased',
        anchor: {
          kind: 'text_quote',
          field: 'narrative.nar_living.title',
          exact: 'Family Reunion',
          prefix: '',
          suffix: '',
          revision_id: 1,
        },
      })
    ).toBe(true);
    expect(
      await service.isEntityLivingLinked({
        entityType: 'person',
        entityId: 'per_deceased',
        anchor: {
          kind: 'text_quote',
          field: 'narrative.nar_deceased.summary',
          exact: 'Historical mill',
          prefix: '',
          suffix: '',
          revision_id: 1,
        },
      })
    ).toBe(false);
    expect(
      await service.isEntityLivingLinked({
        entityType: 'person',
        entityId: 'per_deceased',
        anchor: {
          kind: 'text_quote',
          field: 'timeline.evt_living',
          exact: 'Graduation',
          prefix: '',
          suffix: '',
          revision_id: 1,
        },
      })
    ).toBe(true);
    expect(
      await service.isEntityLivingLinked({
        entityType: 'person',
        entityId: 'per_deceased',
        anchor: {
          kind: 'text_quote',
          field: 'narrative.nar_missing.title',
          exact: 'Missing target',
          prefix: '',
          suffix: '',
          revision_id: 1,
        },
      })
    ).toBe(true);
    expect(
      await service.isEntityLivingLinked({
        entityType: 'person',
        entityId: 'per_deceased',
        linkedSources: [{ id: 'plc_living_home', title: 'Home', kind: 'place' }],
      })
    ).toBe(true);
    expect(
      await service.isEntityLivingLinked({
        entityType: 'person',
        entityId: 'per_deceased',
        linkedSources: [{ id: 'src_living_doc', title: 'Letter', kind: 'source' }],
      })
    ).toBe(true);
    expect(
      await service.isEntityLivingLinked({
        entityType: 'person',
        entityId: 'per_deceased',
        linkedSources: [{ id: 'med_living', title: 'Untyped living media' }],
      })
    ).toBe(true);
    expect(
      await service.isEntityLivingLinked({
        entityType: 'person',
        entityId: 'per_deceased',
        linkedSources: [{ id: 'src_1910_census', title: 'Untyped deceased census' }],
      })
    ).toBe(false);
    expect(
      await service.isEntityLivingLinked({
        entityType: 'person',
        entityId: 'per_deceased',
        linkedSources: [{ id: 'untyped_missing_id', title: 'Missing untyped source' }],
      })
    ).toBe(true);
    expect(
      await service.isEntityLivingLinked({
        entityType: 'person',
        entityId: 'per_soft_deleted_living',
      })
    ).toBe(true);
    expect(
      await service.isEntityLivingLinked({
        entityType: 'media',
        entityId: 'med_soft_deleted_living',
      })
    ).toBe(true);
    expect(
      await service.isEntityLivingLinked({
        entityType: 'person',
        entityId: 'per_completely_absent',
      })
    ).toBe(true);

    // Defect 2: dotted narrative sub-field binds to narrative revision & populates entity_revisions['narrative.nar_deceased']
    const narDeceasedRow = await ports.repository.getEntity('narrative', 'nar_deceased');
    const dottedNarThread = await service.createThread({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: {
          kind: 'text_quote',
          field: 'narrative.nar_deceased.title',
          exact: 'Mill History',
          prefix: '',
          suffix: '',
          revision_id: 1,
        },
        thread_kind: 'comment',
        body_md: 'Dotted narrative sub-field anchor test',
        notify_on_complete: false,
      },
    });
    expect(dottedNarThread.revision_id).toBe(narDeceasedRow!.current_revision_id);

    const livingNarThreadOnDeceased = await service.createThread({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: {
          kind: 'text_quote',
          field: 'narrative.nar_living.summary',
          exact: 'reunion',
          prefix: '',
          suffix: '',
          revision_id: 1,
        },
        thread_kind: 'comment',
        body_md: 'Living narrative anchor on deceased page',
        notify_on_complete: false,
      },
    });

    // Defect 3a: createThread rejects media_region targeting living-linked media even on a non-media entity when stripLivingPortraits is true
    await expect(
      service.createThread({
        entityType: 'person',
        entityId: 'per_deceased',
        principal: VIEWER_PRINCIPAL,
        input: {
          anchor: {
            kind: 'media_region',
            media_id: 'med_living',
            x: 0.1,
            y: 0.1,
            w: 0.2,
            h: 0.2,
            revision_id: 1,
          },
          thread_kind: 'comment',
          body_md: 'Attempt to pin region on living media from deceased person',
          notify_on_complete: false,
        },
      })
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    // Seed a living-media-anchored thread directly via store (as if stripLivingPortraits was toggled on later)
    const hiddenMediaThread = await ports.discussionStore.createThreadWithOpeningComment({
      thread_id: 'thr_hidden_living_media',
      entity_type: 'person',
      entity_id: 'per_deceased',
      revision_id: 1,
      anchor: {
        kind: 'media_region',
        media_id: 'med_living',
        x: 0.1,
        y: 0.1,
        w: 0.2,
        h: 0.2,
        revision_id: 1,
      },
      thread_kind: 'comment',
      author_id: VIEWER_PRINCIPAL.email,
      author_key: await deriveUserActorKey(VIEWER_PRINCIPAL.email),
      author_name: VIEWER_PRINCIPAL.display_name,
      notify_on_complete: false,
      created_at: ports.clock.nowIso(),
      opening_comment: {
        comment_id: 'cmt_hidden_living_media',
        thread_id: 'thr_hidden_living_media',
        author_id: VIEWER_PRINCIPAL.email,
        author_key: await deriveUserActorKey(VIEWER_PRINCIPAL.email),
        author_name: VIEWER_PRINCIPAL.display_name,
        author_role: 'viewer',
        body_md: 'Legacy living media region comment',
        is_resolution: false,
        created_at: ports.clock.nowIso(),
      },
    });

    // Defect 3b: private mode with stripLivingPortraits strips living-media thread and omits media.med_living from entity_revisions
    const privateList = await service.listEntityDiscussions({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
    });
    expect(privateList.threads.map((t) => t.thread_id)).toContain(dottedNarThread.thread_id);
    expect(privateList.threads.map((t) => t.thread_id)).toContain(livingNarThreadOnDeceased.thread_id);
    expect(privateList.threads.map((t) => t.thread_id)).not.toContain(hiddenMediaThread.thread_id);
    expect(privateList.entity_revisions?.['narrative.nar_deceased']).toBe(
      narDeceasedRow!.current_revision_id
    );
    expect(privateList.entity_revisions?.['media.med_living']).toBeUndefined();

    // Defect 3c: public anonymous caller filters out living-linked narrative/media threads AND omits them from entity_revisions
    const publicService = new DiscussionService({
      repository: ports.repository,
      discussionStore: ports.discussionStore,
      emailSender: ports.emailSender,
      clock: ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
      mode: 'public',
    });
    const publicAnonList = await publicService.listEntityDiscussions({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: { kind: 'anonymous' },
    });
    expect(publicAnonList.threads.map((t) => t.thread_id)).toEqual([dottedNarThread.thread_id]);
    expect(publicAnonList.entity_revisions).toEqual({
      'narrative.nar_deceased': narDeceasedRow!.current_revision_id,
    });

    // Defect 4: revoked/deleted requester user never receives completion email
    const revokedReq = await service.createThread({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Will be revoked before completion',
        notify_on_complete: true,
      },
    });
    await ports.repository.deleteUser(VIEWER_PRINCIPAL.email);
    const revokedComplete = await service.completeResearchRequest({
      threadId: revokedReq.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: { resolution_summary: 'Answered after user revocation.', linked_sources: [], send_email: true },
    });
    expect(revokedComplete.email_sent).toBe(false);
    expect(revokedComplete.email_skipped_reason).toBe('requester_not_found');
    expect(ports.emailSender.sentEmails).toHaveLength(0);

    // Restore viewer user for remaining tests
    await ports.repository.upsertUser({
      email: VIEWER_PRINCIPAL.email,
      display_name: VIEWER_PRINCIPAL.display_name,
      role: 'viewer',
      added_by: ADMIN_PRINCIPAL.email,
      added_at: '2026-01-03T00:00:00.000Z',
      last_login_at: '2026-06-03T00:00:00.000Z',
      research_email_opt_out: false,
    });

    // Defect 5: concurrent claim race (same researcher -> idempotent 200; other researcher -> 409 ALREADY_CLAIMED) and addReply on deleted thread -> 404
    const raceClaimReq = await service.createThread({
      entityType: 'place',
      entityId: 'plc_mill',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Concurrent claim race check',
        notify_on_complete: false,
      },
    });
    const originalClaim = ports.discussionStore.claimResearchRequest.bind(ports.discussionStore);
    const racingStore: typeof ports.discussionStore = Object.assign(
      Object.create(Object.getPrototypeOf(ports.discussionStore)),
      ports.discussionStore,
      {
        claimResearchRequest: async (input: Parameters<typeof originalClaim>[0]) => {
          // Simulate another request claiming first so atomic UPDATE returns null
          await originalClaim({
            thread_id: input.thread_id,
            claimed_by_email: EDITOR_PRINCIPAL.email,
            claimed_by_name: EDITOR_PRINCIPAL.display_name,
            updated_at: input.updated_at,
          });
          return null;
        },
      }
    );
    const racingService = new DiscussionService({
      repository: ports.repository,
      discussionStore: racingStore,
      emailSender: ports.emailSender,
      clock: ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
    });
    // Same researcher wins the race -> idempotent success
    const idempotentRaceClaim = await racingService.claimResearchRequest({
      threadId: raceClaimReq.thread_id,
      principal: EDITOR_PRINCIPAL,
    });
    expect(idempotentRaceClaim.status).toBe('in_progress');
    expect(idempotentRaceClaim.claimed_by_name).toBe(EDITOR_PRINCIPAL.display_name);

    // Different researcher loses the race -> 409 ALREADY_CLAIMED
    const raceClaimReq2 = await service.createThread({
      entityType: 'place',
      entityId: 'plc_mill',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Competing researcher claim race',
        notify_on_complete: false,
      },
    });
    await expect(
      racingService.claimResearchRequest({
        threadId: raceClaimReq2.thread_id,
        principal: ADMIN_PRINCIPAL,
      })
    ).rejects.toMatchObject({ status: 409, code: 'ALREADY_CLAIMED' });

    // addReply when thread is soft-deleted concurrently between getThreadById and insertComment -> 404
    const replyRaceThread = await service.createThread({
      entityType: 'place',
      entityId: 'plc_mill',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'comment',
        body_md: 'Will be deleted mid-reply',
        notify_on_complete: false,
      },
    });
    const originalInsertComment = ports.discussionStore.insertComment.bind(ports.discussionStore);
    const deleteMidReplyStore: typeof ports.discussionStore = Object.assign(
      Object.create(Object.getPrototypeOf(ports.discussionStore)),
      ports.discussionStore,
      {
        insertComment: async (input: Parameters<typeof originalInsertComment>[0]) => {
          await ports.discussionStore.softDeleteComment(
            replyRaceThread.comments[0]!.comment_id,
            ports.clock.nowIso()
          );
          return originalInsertComment(input);
        },
      }
    );
    const deleteMidReplyService = new DiscussionService({
      repository: ports.repository,
      discussionStore: deleteMidReplyStore,
      emailSender: ports.emailSender,
      clock: ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
    });
    await expect(
      deleteMidReplyService.addReply({
        threadId: replyRaceThread.thread_id,
        principal: EDITOR_PRINCIPAL,
        input: { body_md: 'Late reply' },
      })
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    // addReply must not call getThreadById before insertComment, while still returning 404 NOT_FOUND for missing or soft-deleted threads
    let getThreadByIdCalls = 0;
    const noPrecheckStore: typeof ports.discussionStore = Object.assign(
      Object.create(Object.getPrototypeOf(ports.discussionStore)),
      ports.discussionStore,
      {
        getThreadById: async (threadId: string) => {
          getThreadByIdCalls += 1;
          return ports.discussionStore.getThreadById(threadId);
        },
      }
    );
    const noPrecheckService = new DiscussionService({
      repository: ports.repository,
      discussionStore: noPrecheckStore,
      emailSender: ports.emailSender,
      clock: ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
    });
    const activeReplyThread = await noPrecheckService.createThread({
      entityType: 'place',
      entityId: 'plc_mill',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'comment',
        body_md: 'Active thread for direct insertComment test',
        notify_on_complete: false,
      },
    });
    getThreadByIdCalls = 0;
    const directReply = await noPrecheckService.addReply({
      threadId: activeReplyThread.thread_id,
      principal: EDITOR_PRINCIPAL,
      input: { body_md: 'Direct reply without getThreadById' },
    });
    expect(directReply.body_md).toBe('Direct reply without getThreadById');
    expect(getThreadByIdCalls).toBe(0);

    await expect(
      noPrecheckService.addReply({
        threadId: 'thr_does_not_exist',
        principal: EDITOR_PRINCIPAL,
        input: { body_md: 'Reply to missing thread' },
      })
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(getThreadByIdCalls).toBe(0);

    await expect(
      noPrecheckService.addReply({
        threadId: replyRaceThread.thread_id,
        principal: EDITOR_PRINCIPAL,
        input: { body_md: 'Reply to soft-deleted thread' },
      })
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(getThreadByIdCalls).toBe(0);

    // Defect 6: deterministic retry payload across >=1s delay + different retrying researcher + pre-send concurrency lock
    const capturedPayloads: TransactionalEmailMessage[] = [];
    let failFirstSend = true;
    let markEnteredSecondSend: (() => void) | null = null;
    const enteredSecondSend = new Promise<void>((resolve) => {
      markEnteredSecondSend = resolve;
    });
    let releaseInFlightSend: (() => void) | null = null;
    const lockEmailSender = {
      configured: true,
      async sendMagicLink() {},
      async sendEmail(msg: TransactionalEmailMessage) {
        capturedPayloads.push(msg);
        if (failFirstSend) {
          failFirstSend = false;
          throw new Error('Transient upstream 503');
        }
        await new Promise<void>((resolve) => {
          releaseInFlightSend = resolve;
          markEnteredSecondSend?.();
        });
        return { messageId: 'resend_det_1' };
      },
    };
    const detService = new DiscussionService({
      repository: ports.repository,
      discussionStore: ports.discussionStore,
      emailSender: lockEmailSender,
      clock: ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
    });
    const detReq = await detService.createThread({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Check deterministic email retry payload',
        notify_on_complete: true,
      },
    });
    const firstAttempt = await detService.completeResearchRequest({
      threadId: detReq.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: { resolution_summary: 'Verified birth register.', linked_sources: [], send_email: true },
    });
    expect(firstAttempt.email_sent).toBe(false);
    expect(firstAttempt.email_skipped_reason).toBe('delivery_failed');

    // Advance clock by 5 seconds and retry with a DIFFERENT principal (ADMIN_PRINCIPAL)
    ports.clock.advanceMs(5_000);
    const secondAttemptPromise = detService.completeResearchRequest({
      threadId: detReq.thread_id,
      principal: ADMIN_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: { resolution_summary: 'Ignored overwrite attempt', linked_sources: [], send_email: true },
    });
    await enteredSecondSend;

    // Concurrent third call while sendEmail is in flight must NOT call sendEmail again
    const concurrentThird = await detService.completeResearchRequest({
      threadId: detReq.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: { resolution_summary: 'Concurrent duplicate', linked_sources: [], send_email: true },
    });
    expect(concurrentThird.email_sent).toBe(false);
    expect(concurrentThird.email_skipped_reason).toBe('already_sending');

    releaseInFlightSend!();
    const secondAttempt = await secondAttemptPromise;
    expect(secondAttempt.email_sent).toBe(true);
    expect(capturedPayloads).toHaveLength(2);
    // Byte-identical payloads under the same Idempotency-Key despite 5s delay and different retrying user
    expect(capturedPayloads[1]).toEqual(capturedPayloads[0]);
    expect(capturedPayloads[1]!.text).toContain(EDITOR_PRINCIPAL.display_name);
    expect(capturedPayloads[1]!.text).not.toContain(ADMIN_PRINCIPAL.display_name);

    // Additional fail-closed & concurrency edge branches for DiscussionService
    // a) Malformed person/event/media payloads, living_redacted narrative, narrative missing event_id, media with missing event_id
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: {
        author_id: ADMIN_PRINCIPAL.email,
        author_name: ADMIN_PRINCIPAL.display_name,
        author_type: 'human',
      },
      nowIso: '2026-06-04T12:00:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_redacted',
          expected_parent_revision_id: null,
          summary: 'Seed living_redacted narrative',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_redacted',
            slug: 'redacted-story',
            title: 'Redacted Story',
            body_md: 'Hidden',
            living_redacted: true,
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_missing_evt',
          expected_parent_revision_id: null,
          summary: 'Seed narrative referencing missing event',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_missing_evt',
            slug: 'missing-evt-story',
            title: 'Missing Event Story',
            body_md: 'Refers to missing event',
            event_ids: ['evt_absent'],
          },
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_missing_evt',
          expected_parent_revision_id: null,
          summary: 'Seed media referencing missing event',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'med_missing_evt',
            kind: 'family_photo',
            person_id: 'per_deceased',
            event_id: 'evt_absent',
            file: '/media/missing-evt.jpg',
            caption: 'Photo with missing event',
          },
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_malformed_row',
          expected_parent_revision_id: null,
          summary: 'Seed malformed media payload',
          has_primary_source: true,
          before_json: null,
          after_json: { bad: true },
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'evt_malformed_row',
          expected_parent_revision_id: null,
          summary: 'Seed malformed event payload',
          has_primary_source: true,
          before_json: null,
          after_json: { bad: true },
        },
      ],
    });
    expect(await service.isEntityLivingLinked({ entityType: 'narrative', entityId: 'nar_redacted' })).toBe(
      true
    );
    expect(await service.isEntityLivingLinked({ entityType: 'narrative', entityId: 'nar_missing_evt' })).toBe(
      true
    );
    expect(await service.isEntityLivingLinked({ entityType: 'media', entityId: 'med_missing_evt' })).toBe(
      true
    );
    expect(await service.isEntityLivingLinked({ entityType: 'media', entityId: 'med_malformed_row' })).toBe(
      true
    );
    expect(await service.isEntityLivingLinked({ entityType: 'event', entityId: 'evt_malformed_row' })).toBe(
      true
    );

    // b) Thread with linked_sources referencing living media (both typed and untyped) is stripped under stripLivingPortraits
    const linkedLivingMediaThread = await ports.discussionStore.createThreadWithOpeningComment({
      thread_id: 'thr_linked_living_media',
      entity_type: 'place',
      entity_id: 'plc_mill',
      revision_id: 1,
      anchor: { kind: 'whole_entity', revision_id: 1 },
      thread_kind: 'research_request',
      author_id: VIEWER_PRINCIPAL.email,
      author_key: await deriveUserActorKey(VIEWER_PRINCIPAL.email),
      author_name: VIEWER_PRINCIPAL.display_name,
      notify_on_complete: false,
      created_at: ports.clock.nowIso(),
      opening_comment: {
        comment_id: 'cmt_linked_living_media',
        thread_id: 'thr_linked_living_media',
        author_id: VIEWER_PRINCIPAL.email,
        author_key: await deriveUserActorKey(VIEWER_PRINCIPAL.email),
        author_name: VIEWER_PRINCIPAL.display_name,
        author_role: 'viewer',
        body_md: 'Has living linked media source',
        is_resolution: false,
        created_at: ports.clock.nowIso(),
      },
    });
    await ports.discussionStore.completeResearchRequest({
      thread_id: linkedLivingMediaThread.thread_id,
      resolution_summary: 'Linked a living photo.',
      linked_sources: [{ id: 'med_living', title: 'Living photo' }],
      resolution_comment: {
        comment_id: 'cmt_linked_living_media_res',
        thread_id: linkedLivingMediaThread.thread_id,
        author_id: EDITOR_PRINCIPAL.email,
        author_key: await deriveUserActorKey(EDITOR_PRINCIPAL.email),
        author_name: EDITOR_PRINCIPAL.display_name,
        author_role: 'editor',
        body_md: 'Linked a living photo.',
        is_resolution: true,
        created_at: ports.clock.nowIso(),
      },
      completed_at: ports.clock.nowIso(),
    });
    const millList = await service.listEntityDiscussions({
      entityType: 'place',
      entityId: 'plc_mill',
      principal: VIEWER_PRINCIPAL,
    });
    expect(millList.threads.map((t) => t.thread_id)).not.toContain(linkedLivingMediaThread.thread_id);

    // c) Concurrent completeResearchRequest race (another researcher answered first) and recordCompletionEmailSent failure keeps lock
    const raceCompReq = await service.createThread({
      entityType: 'place',
      entityId: 'plc_mill',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Concurrent completion race',
        notify_on_complete: true,
      },
    });
    const origComplete = ports.discussionStore.completeResearchRequest.bind(ports.discussionStore);
    const racingCompleteStore: typeof ports.discussionStore = Object.assign(
      Object.create(Object.getPrototypeOf(ports.discussionStore)),
      ports.discussionStore,
      {
        completeResearchRequest: async (input: Parameters<typeof origComplete>[0]) => {
          await origComplete(input);
          return null;
        },
        recordCompletionEmailSent: async () => {
          throw new Error('Simulated D1 blip after sendEmail succeeded');
        },
      }
    );
    let postSendCount = 0;
    const racingCompleteService = new DiscussionService({
      repository: ports.repository,
      discussionStore: racingCompleteStore,
      emailSender: {
        configured: true,
        async sendMagicLink() {},
        async sendEmail() {
          postSendCount += 1;
          return { messageId: 'resend_after_race' };
        },
      },
      clock: ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
    });
    const raceCompleted = await racingCompleteService.completeResearchRequest({
      threadId: raceCompReq.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: { resolution_summary: 'Race answered.', linked_sources: [], send_email: true },
    });
    expect(raceCompleted.email_sent).toBe(true);
    expect(postSendCount).toBe(1);
    // Retrying after recordCompletionEmailSent threw MUST NOT resend because sending:... lock stayed intact
    const afterBlipRetry = await racingCompleteService.completeResearchRequest({
      threadId: raceCompReq.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: { resolution_summary: 'Retry after blip', linked_sources: [], send_email: true },
    });
    expect(afterBlipRetry.email_sent).toBe(false);
    expect(afterBlipRetry.email_skipped_reason).toBe('already_sending');
    expect(postSendCount).toBe(1);
  });

  it('batches privacy checks in bounded waves via getEntitiesBatch, falls back to parallel getEntity, and preserves all privacy edge cases', async () => {
    const { ports } = await seedFixtureArchive();

    // Seed additional privacy edge-case entities:
    // - soft-deleted living person
    // - deceased media referencing event with soft-deleted living person
    // - deceased place/source/media/person for 4-kind untyped linked source probing
    // - malformed event & media rows
    // - deceased narrative & event for anchored sub-entities and entity_revisions
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: {
        author_id: ADMIN_PRINCIPAL.email,
        author_name: ADMIN_PRINCIPAL.display_name,
        author_type: 'human',
      },
      nowIso: '2026-06-05T12:00:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_soft_deleted_living',
          expected_parent_revision_id: null,
          summary: 'Seed living person to soft-delete',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'per_soft_deleted_living',
            slug: 'deleted-living-relative',
            full_name: 'Jordan Alder',
            given_name: 'Jordan',
            surname: 'Alder',
            is_living: true,
            birth_edtf: '1998-01-01',
            death_edtf: '',
          },
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'evt_soft_deleted_living',
          expected_parent_revision_id: null,
          summary: 'Event with soft-deleted living participant',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'evt_soft_deleted_living',
            title: 'Private Gathering',
            scope: 'family',
            event_kind: 'point_event',
            edtf_date: '2019-06-01',
            place_id: 'plc_mill',
            summary: 'Private gathering.',
            participants: [
              { person_id: 'per_deceased', role: 'honoree' },
              { person_id: 'per_soft_deleted_living', role: 'attendee' },
            ],
          },
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_via_soft_deleted_event',
          expected_parent_revision_id: null,
          summary: 'Media referencing event with soft-deleted living person',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'med_via_soft_deleted_event',
            kind: 'family_photo',
            person_ids: ['per_deceased'],
            event_id: 'evt_soft_deleted_living',
            file: '/media/private-gathering.jpg',
            caption: 'Gathering photo',
          },
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_malformed_batch',
          expected_parent_revision_id: null,
          summary: 'Malformed media row',
          has_primary_source: true,
          before_json: null,
          after_json: { invalid_media: true },
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'evt_malformed_batch',
          expected_parent_revision_id: null,
          summary: 'Malformed event row',
          has_primary_source: true,
          before_json: null,
          after_json: { invalid_event: true },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_deceased_batch',
          expected_parent_revision_id: null,
          summary: 'Deceased narrative for sub-entity anchor',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_deceased_batch',
            slug: 'mill-story',
            title: 'Mill Story',
            body_md: 'Story of the historic timber mill.',
            subject_person_id: 'per_deceased',
            person_ids: ['per_deceased'],
            event_ids: ['evt_deceased'],
          },
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'plc_with_soft_deleted_living',
          expected_parent_revision_id: null,
          summary: 'Place referencing soft-deleted living person',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'plc_with_soft_deleted_living',
            slug: 'private-home',
            name: 'Private Home',
            full_name: 'Private Home, Oregon',
            place_type: 'town',
            parent_id: null,
            person_id: 'per_soft_deleted_living',
          },
        },
      ],
    });

    // Soft-delete per_soft_deleted_living so it is excluded from getLivingPersonIds()
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: {
        author_id: ADMIN_PRINCIPAL.email,
        author_name: ADMIN_PRINCIPAL.display_name,
        author_type: 'human',
      },
      nowIso: '2026-06-05T13:00:00.000Z',
      operations: [
        {
          action: 'delete',
          entity_type: 'person',
          entity_id: 'per_soft_deleted_living',
          expected_parent_revision_id: null,
          summary: 'Soft delete living person',
          has_primary_source: true,
          before_json: null,
          after_json: null,
          soft_delete: true,
        },
      ],
    });

    const authorKey = await deriveUserActorKey(VIEWER_PRINCIPAL.email);
    const seedThread = async (input: {
      readonly id: string;
      readonly entityType?: 'person' | 'place';
      readonly entityId?: string;
      readonly anchor:
        | { readonly kind: 'whole_entity'; readonly revision_id: number }
        | {
            readonly kind: 'text_quote';
            readonly field: string;
            readonly exact: string;
            readonly prefix: string;
            readonly suffix: string;
            readonly revision_id: number;
          }
        | {
            readonly kind: 'media_region';
            readonly media_id: string;
            readonly x: number;
            readonly y: number;
            readonly w: number;
            readonly h: number;
            readonly revision_id: number;
          };
      readonly linkedSources?: ReadonlyArray<{
        readonly id: string;
        readonly title: string;
        readonly kind?: 'person' | 'place' | 'media' | 'source';
      }>;
    }) => {
      await ports.discussionStore.createThreadWithOpeningComment({
        thread_id: input.id,
        entity_type: input.entityType ?? 'person',
        entity_id: input.entityId ?? 'per_deceased',
        revision_id: 1,
        anchor: input.anchor,
        thread_kind: 'research_request',
        author_id: VIEWER_PRINCIPAL.email,
        author_key: authorKey,
        author_name: VIEWER_PRINCIPAL.display_name,
        notify_on_complete: false,
        created_at: '2026-06-06T12:00:00.000Z',
        opening_comment: {
          comment_id: `cmt_${input.id}`,
          thread_id: input.id,
          author_id: VIEWER_PRINCIPAL.email,
          author_key: authorKey,
          author_name: VIEWER_PRINCIPAL.display_name,
          author_role: 'viewer',
          body_md: `Comment for ${input.id}`,
          is_resolution: false,
          created_at: '2026-06-06T12:00:00.000Z',
        },
      });
      if (input.linkedSources && input.linkedSources.length > 0) {
        await ports.discussionStore.completeResearchRequest({
          thread_id: input.id,
          resolution_summary: `Resolved ${input.id}`,
          linked_sources: input.linkedSources,
          resolution_comment: {
            comment_id: `cmt_res_${input.id}`,
            thread_id: input.id,
            author_id: EDITOR_PRINCIPAL.email,
            author_key: await deriveUserActorKey(EDITOR_PRINCIPAL.email),
            author_name: EDITOR_PRINCIPAL.display_name,
            author_role: 'editor',
            body_md: `Resolution for ${input.id}`,
            is_resolution: true,
            created_at: '2026-06-06T12:01:00.000Z',
          },
          completed_at: '2026-06-06T12:01:00.000Z',
        });
      }
    };

    // Zero-thread fast return on plc_mill (no stored threads): zero getEntitiesBatch calls, 1 getEntity (parent)
    const getEntitySpyZero = vi.spyOn(ports.repository, 'getEntity');
    const getEntitiesBatchSpyZero = vi.spyOn(ports.repository, 'getEntitiesBatch');
    const publicService = new DiscussionService({
      repository: ports.repository,
      discussionStore: ports.discussionStore,
      emailSender: ports.emailSender,
      clock: ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
      mode: 'public',
    });
    const zeroResult = await publicService.listEntityDiscussions({
      entityType: 'place',
      entityId: 'plc_mill',
      principal: { kind: 'anonymous' },
    });
    expect(zeroResult.threads).toEqual([]);
    expect(getEntitySpyZero).toHaveBeenCalledTimes(1);
    expect(getEntitiesBatchSpyZero).toHaveBeenCalledTimes(0);
    getEntitySpyZero.mockRestore();
    getEntitiesBatchSpyZero.mockRestore();

    // Seed privacy edge-case threads on per_deceased:
    // 1. Visible: untyped linked sources across all 4 candidate kinds (person, media, place, source)
    await seedThread({
      id: 'thr_visible_four_kinds',
      anchor: {
        kind: 'text_quote',
        field: 'timeline.evt_deceased.summary',
        exact: 'Arthur opened',
        prefix: '',
        suffix: '',
        revision_id: 1,
      },
      linkedSources: [
        { id: 'per_deceased', title: 'Arthur (untyped person)' },
        { id: 'med_deceased', title: 'Mill photo (untyped media)' },
        { id: 'plc_mill', title: 'Mill (untyped place)' },
        { id: 'src_1910_census', title: '1910 Census (untyped source)' },
      ],
    });
    // 2. Visible: anchored to deceased media_region & narrative
    await seedThread({
      id: 'thr_visible_media_anchor',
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
    await seedThread({
      id: 'thr_visible_narrative_anchor',
      anchor: {
        kind: 'text_quote',
        field: 'narrative.nar_deceased_batch.body_md',
        exact: 'historic timber mill',
        prefix: '',
        suffix: '',
        revision_id: 1,
      },
    });
    // 3. Hidden in public + stripLivingPortraits: media_region referencing soft-deleted living person via event
    await seedThread({
      id: 'thr_hidden_soft_deleted_living_media',
      anchor: {
        kind: 'media_region',
        media_id: 'med_via_soft_deleted_event',
        x: 0.1,
        y: 0.1,
        w: 0.2,
        h: 0.2,
        revision_id: 1,
      },
    });
    // 4. Hidden in public only: linked source referencing place with soft-deleted living person
    await seedThread({
      id: 'thr_hidden_soft_deleted_living_place',
      anchor: { kind: 'whole_entity', revision_id: 1 },
      linkedSources: [{ id: 'plc_with_soft_deleted_living', title: 'Private home', kind: 'place' }],
    });
    // 5. Hidden in public only: missing typed linked source
    await seedThread({
      id: 'thr_hidden_missing_typed_source',
      anchor: { kind: 'whole_entity', revision_id: 1 },
      linkedSources: [{ id: 'src_missing_xyz', title: 'Missing source', kind: 'source' }],
    });
    // 6. Hidden in public only: missing untyped linked source
    await seedThread({
      id: 'thr_hidden_missing_untyped_source',
      anchor: { kind: 'whole_entity', revision_id: 1 },
      linkedSources: [{ id: 'unknown_id_xyz', title: 'Missing untyped' }],
    });
    // 7. Hidden in public + stripLivingPortraits: malformed media_region anchor
    await seedThread({
      id: 'thr_hidden_malformed_media',
      anchor: {
        kind: 'media_region',
        media_id: 'med_malformed_batch',
        x: 0.1,
        y: 0.1,
        w: 0.2,
        h: 0.2,
        revision_id: 1,
      },
    });
    // 8. Hidden in public only: malformed timeline event anchor
    await seedThread({
      id: 'thr_hidden_malformed_event',
      anchor: {
        kind: 'text_quote',
        field: 'timeline.evt_malformed_batch.summary',
        exact: 'bad',
        prefix: '',
        suffix: '',
        revision_id: 1,
      },
    });
    // 9. Hidden in public + stripLivingPortraits: typed living media linked source
    await seedThread({
      id: 'thr_hidden_typed_living_media_source',
      anchor: { kind: 'whole_entity', revision_id: 1 },
      linkedSources: [{ id: 'med_living', title: 'Living portrait', kind: 'media' }],
    });
    // 10. Hidden in public + stripLivingPortraits: untyped living media linked source
    await seedThread({
      id: 'thr_hidden_untyped_living_media_source',
      anchor: { kind: 'whole_entity', revision_id: 1 },
      linkedSources: [{ id: 'med_living', title: 'Living portrait untyped' }],
    });

    // Build fallback repository without getEntitiesBatch to assert byte-equivalent results
    const fallbackRepo = Object.assign(
      Object.create(Object.getPrototypeOf(ports.repository)),
      ports.repository,
      { getEntitiesBatch: undefined }
    );

    const noStripConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: SITE_CONFIG.site,
      brand: SITE_CONFIG.brand,
      privacy: { livingCutoffYears: 110, stripLivingPortraits: false, referenceYear: 2026 },
    });

    const modes = [
      {
        name: 'public_anonymous',
        mode: 'public' as const,
        config: SITE_CONFIG,
        principal: { kind: 'anonymous' as const },
      },
      {
        name: 'private_auth_strip_portraits',
        mode: 'private' as const,
        config: SITE_CONFIG,
        principal: VIEWER_PRINCIPAL,
      },
      {
        name: 'private_auth_no_strip',
        mode: 'private' as const,
        config: noStripConfig,
        principal: VIEWER_PRINCIPAL,
      },
    ];

    for (const m of modes) {
      const getEntitySpy = vi.spyOn(ports.repository, 'getEntity');
      const getEntitiesBatchSpy = vi.spyOn(ports.repository, 'getEntitiesBatch');

      const batchedService = new DiscussionService({
        repository: ports.repository,
        discussionStore: ports.discussionStore,
        emailSender: ports.emailSender,
        clock: ports.clock,
        siteConfig: m.config,
        sessionSecret: TEST_SECRET,
        mode: m.mode,
      });
      const fallbackService = new DiscussionService({
        repository: fallbackRepo,
        discussionStore: ports.discussionStore,
        emailSender: ports.emailSender,
        clock: ports.clock,
        siteConfig: m.config,
        sessionSecret: TEST_SECRET,
        mode: m.mode,
      });

      const batchedResult = await batchedService.listEntityDiscussions({
        entityType: 'person',
        entityId: 'per_deceased',
        principal: m.principal,
      });

      // Regression assertion: only 1 getEntity call (parent row) and bounded <= 3 getEntitiesBatch calls
      expect(getEntitySpy).toHaveBeenCalledTimes(1);
      expect(getEntitiesBatchSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(getEntitiesBatchSpy.mock.calls.length).toBeLessThanOrEqual(3);

      getEntitySpy.mockRestore();
      getEntitiesBatchSpy.mockRestore();

      const fallbackResult = await fallbackService.listEntityDiscussions({
        entityType: 'person',
        entityId: 'per_deceased',
        principal: m.principal,
      });

      // Byte-equivalent results between batched and parallel fallback paths
      expect(batchedResult).toEqual(fallbackResult);

      const visibleIds = batchedResult.threads.map((t) => t.thread_id);
      if (m.name === 'public_anonymous') {
        expect(visibleIds.sort()).toEqual([
          'thr_visible_four_kinds',
          'thr_visible_media_anchor',
          'thr_visible_narrative_anchor',
        ]);
        expect(batchedResult.entity_revisions).toEqual({
          'timeline.evt_deceased': expect.any(Number),
          'media.med_deceased': expect.any(Number),
          'narrative.nar_deceased_batch': expect.any(Number),
        });
      } else if (m.name === 'private_auth_strip_portraits') {
        expect(visibleIds).toContain('thr_visible_four_kinds');
        expect(visibleIds).toContain('thr_visible_media_anchor');
        expect(visibleIds).toContain('thr_hidden_soft_deleted_living_place');
        expect(visibleIds).toContain('thr_hidden_missing_typed_source');
        expect(visibleIds).not.toContain('thr_hidden_soft_deleted_living_media');
        expect(visibleIds).not.toContain('thr_hidden_malformed_media');
        expect(visibleIds).not.toContain('thr_hidden_typed_living_media_source');
        expect(visibleIds).not.toContain('thr_hidden_untyped_living_media_source');
      } else {
        expect(visibleIds).toHaveLength(11);
      }
    }
  });

  it('scopes row/living caches strictly per call so mutations immediately take effect and enforces batched privacy on linked narrative threads', async () => {
    const { ports } = await seedFixtureArchive();
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: {
        author_id: ADMIN_PRINCIPAL.email,
        author_name: ADMIN_PRINCIPAL.display_name,
        author_type: 'human',
      },
      nowIso: '2026-06-05T12:00:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_public_bio',
          expected_parent_revision_id: null,
          summary: 'Seed public narrative for deceased person',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_public_bio',
            title: 'Public Mill Sketch',
            subject_person_id: 'per_deceased',
            body_md: 'Built the mill in 1892.',
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_living_coauthor',
          expected_parent_revision_id: null,
          summary: 'Seed narrative mentioning both deceased and living persons',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_living_coauthor',
            title: 'Family Interview',
            subject_person_id: 'per_deceased',
            person_ids: ['per_living'],
            body_md: 'Oral history note.',
          },
        },
      ],
    });

    const publicService = new DiscussionService({
      repository: ports.repository,
      discussionStore: ports.discussionStore,
      emailSender: ports.emailSender,
      clock: ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
      mode: 'public',
    });

    await publicService.createThread({
      entityType: 'narrative',
      entityId: 'nar_public_bio',
      principal: VIEWER_PRINCIPAL,
      input: {
        thread_kind: 'comment',
        anchor: {
          kind: 'text_quote',
          field: 'body_md',
          exact: 'Built the mill',
          prefix: '',
          suffix: ' in 1892.',
          revision_id: 1,
        },
        body_md: 'Verify mill year.',
        notify_on_complete: false,
      },
    });
    const viewerActorKey = await deriveUserActorKey(VIEWER_PRINCIPAL.email);
    await ports.discussionStore.createThreadWithOpeningComment({
      thread_id: 'thr_nar_living_media',
      entity_type: 'narrative',
      entity_id: 'nar_public_bio',
      revision_id: 1,
      anchor: {
        kind: 'media_region',
        media_id: 'med_living',
        x: 0.1,
        y: 0.1,
        w: 0.2,
        h: 0.2,
        revision_id: 1,
      },
      thread_kind: 'comment',
      author_id: VIEWER_PRINCIPAL.email,
      author_key: viewerActorKey,
      author_name: VIEWER_PRINCIPAL.display_name,
      notify_on_complete: false,
      created_at: '2026-06-05T12:01:00.000Z',
      opening_comment: {
        comment_id: 'cmt_nar_living_media',
        thread_id: 'thr_nar_living_media',
        author_id: VIEWER_PRINCIPAL.email,
        author_key: viewerActorKey,
        author_name: VIEWER_PRINCIPAL.display_name,
        author_role: VIEWER_PRINCIPAL.role,
        body_md: 'Living photo anchor on public narrative.',
        is_resolution: false,
        created_at: '2026-06-05T12:01:00.000Z',
      },
    });
    await publicService.createThread({
      entityType: 'narrative',
      entityId: 'nar_living_coauthor',
      principal: VIEWER_PRINCIPAL,
      input: {
        thread_kind: 'comment',
        anchor: { kind: 'whole_entity', revision_id: 1 },
        body_md: 'Question on living-linked narrative.',
        notify_on_complete: false,
      },
    });

    const firstRead = await publicService.listEntityDiscussions({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: { kind: 'anonymous' },
    });
    expect(firstRead.threads.map((t) => t.comments[0]?.body_md)).toEqual(['Verify mill year.']);
    expect(firstRead.threads.some((t) => t.thread_id === 'thr_nar_living_media')).toBe(false);

    // Mutate nar_public_bio to reference a living person; the SAME service instance must immediately fail closed.
    const existingNar = await ports.repository.getEntity('narrative', 'nar_public_bio');
    expect(existingNar && !('edge' in existingNar)).toBe(true);
    const narRow = existingNar && !('edge' in existingNar) ? existingNar : null;
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: {
        author_id: ADMIN_PRINCIPAL.email,
        author_name: ADMIN_PRINCIPAL.display_name,
        author_type: 'human',
      },
      nowIso: '2026-06-06T12:00:00.000Z',
      operations: [
        {
          action: 'update',
          entity_type: 'narrative',
          entity_id: 'nar_public_bio',
          expected_parent_revision_id: narRow?.current_revision_id ?? null,
          summary: 'Link living relative to narrative',
          has_primary_source: true,
          before_json: narRow?.data ?? null,
          after_json: {
            ...(narRow?.data ?? {}),
            person_ids: ['per_living'],
          },
        },
      ],
    });

    const secondRead = await publicService.listEntityDiscussions({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: { kind: 'anonymous' },
    });
    expect(secondRead.threads).toEqual([]);
  });

  it('returns status counts via getResearchRequestCounts with editor/admin RBAC and batches listResearchRequests in bounded waves with zero getEntity calls', async () => {
    const { service, ports } = await seedFixtureArchive();
    const viewerKey = await deriveUserActorKey(VIEWER_PRINCIPAL.email);

    // Seed an additional narrative, event, media, and soft-deleted entity to exercise all wave paths
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: {
        author_id: ADMIN_PRINCIPAL.email,
        author_name: ADMIN_PRINCIPAL.display_name,
        author_type: 'human',
      },
      nowIso: '2026-06-02T12:00:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'evt_batch_1',
          expected_parent_revision_id: null,
          summary: 'Add deceased event',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'evt_batch_1',
            title: 'Mill Opening',
            scope: 'family',
            event_kind: 'point_event',
            edtf_date: '1892-05-01',
            summary: 'Opened the mill.',
            participants: [{ person_id: 'per_deceased', role: 'subject' }],
          },
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_batch_public',
          expected_parent_revision_id: null,
          summary: 'Add public media linked to event',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'med_batch_public',
            kind: 'family_photo',
            event_id: 'evt_batch_1',
            file: '/media/mill.jpg',
            caption: 'Cedar Creek Mill 1892',
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_batch_bio',
          expected_parent_revision_id: null,
          summary: 'Add narrative for deceased person',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_batch_bio',
            title: 'Arthur Biography',
            subject_person_id: 'per_deceased',
            body_md: 'Built the mill in 1892.',
          },
        },
        {
          action: 'create',
          entity_type: 'source',
          entity_id: 'src_batch_census',
          expected_parent_revision_id: null,
          summary: 'Add census source',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'src_batch_census',
            citation: '1900 US Federal Census',
          },
        },
      ],
    });

    // Create 1 plain comment (must be excluded from research request counts) + 4 research requests
    await service.createThread({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'comment',
        body_md: 'Plain comment not in queue',
        notify_on_complete: false,
      },
    });
    const openPersonReq = await service.createThread({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: {
          kind: 'media_region',
          media_id: 'med_batch_public',
          x: 0.1,
          y: 0.1,
          w: 0.2,
          h: 0.2,
          revision_id: 1,
        },
        thread_kind: 'research_request',
        body_md: 'Check mill photo',
        notify_on_complete: false,
      },
    });
    const openNarrativeReq = await service.createThread({
      entityType: 'narrative',
      entityId: 'nar_batch_bio',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Verify narrative date',
        notify_on_complete: false,
      },
    });
    const claimedLivingReq = await service.createThread({
      entityType: 'person',
      entityId: 'per_living',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Living relative question',
        notify_on_complete: false,
      },
    });
    await service.claimResearchRequest({
      threadId: claimedLivingReq.thread_id,
      principal: EDITOR_PRINCIPAL,
    });
    const answeredReq = await service.createThread({
      entityType: 'place',
      entityId: 'plc_mill',
      principal: VIEWER_PRINCIPAL,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Locate mill deed',
        notify_on_complete: false,
      },
    });
    await service.completeResearchRequest({
      threadId: answeredReq.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: {
        resolution_summary: 'Found in 1900 Census.',
        linked_sources: [
          { id: 'src_batch_census', title: '1900 Census' },
          { id: 'med_batch_public', title: 'Mill photo', kind: 'media' },
        ],
        send_email: false,
      },
    });
    // Also add a research request targeting a missing entity directly in the store to verify fail-closed
    await ports.discussionStore.createThreadWithOpeningComment({
      thread_id: 'thr_missing_target',
      entity_type: 'person',
      entity_id: 'per_nonexistent',
      revision_id: 1,
      anchor: { kind: 'whole_entity', revision_id: 1 },
      thread_kind: 'research_request',
      author_id: VIEWER_PRINCIPAL.email,
      author_key: viewerKey,
      author_name: VIEWER_PRINCIPAL.display_name,
      notify_on_complete: false,
      created_at: '2026-06-03T12:00:00.000Z',
      opening_comment: {
        comment_id: 'cmt_missing_target',
        thread_id: 'thr_missing_target',
        author_id: VIEWER_PRINCIPAL.email,
        author_key: viewerKey,
        author_name: VIEWER_PRINCIPAL.display_name,
        author_role: 'viewer',
        body_md: 'Question on deleted/missing person',
        is_resolution: false,
        created_at: '2026-06-03T12:00:00.000Z',
      },
    });

    // 1. RBAC and zero-hydration check for getResearchRequestCounts
    await expect(service.getResearchRequestCounts({ kind: 'anonymous' })).rejects.toMatchObject({
      status: 401,
    });
    await expect(service.getResearchRequestCounts(VIEWER_PRINCIPAL)).rejects.toMatchObject({
      status: 403,
    });
    await expect(service.getResearchRequestCounts(INVITE_PRINCIPAL)).rejects.toMatchObject({
      status: 403,
    });

    const listStoreSpy = vi.spyOn(ports.discussionStore, 'listResearchRequests');
    const countStoreSpy = vi.spyOn(ports.discussionStore, 'countResearchRequestsByStatus');
    const getEntitySpy = vi.spyOn(ports.repository, 'getEntity');
    const getEntitiesBatchSpy = vi.spyOn(ports.repository, 'getEntitiesBatch');

    const countsOnly = await service.getResearchRequestCounts(EDITOR_PRINCIPAL);
    expect(countsOnly).toEqual({ all: 5, open: 3, in_progress: 1, answered: 1 });
    expect(await service.getResearchRequestCounts(ADMIN_PRINCIPAL)).toEqual(countsOnly);
    expect(countStoreSpy).toHaveBeenCalledTimes(2);
    expect(listStoreSpy).not.toHaveBeenCalled();
    expect(getEntitySpy).not.toHaveBeenCalled();
    expect(getEntitiesBatchSpy).not.toHaveBeenCalled();

    // 2. listResearchRequests('open') passes status filter, uses countResearchRequestsByStatus,
    //    invokes bounded getEntitiesBatch waves (<= 3), and invokes ZERO getEntity calls.
    listStoreSpy.mockClear();
    countStoreSpy.mockClear();
    getEntitySpy.mockClear();
    getEntitiesBatchSpy.mockClear();

    const openResult = await service.listResearchRequests({
      status: 'open',
      principal: EDITOR_PRINCIPAL,
    });
    expect(listStoreSpy).toHaveBeenCalledWith('open');
    expect(countStoreSpy).toHaveBeenCalledTimes(1);
    expect(openResult.counts).toEqual({ all: 5, open: 3, in_progress: 1, answered: 1 });
    expect(openResult.items).toHaveLength(3);
    expect(getEntitySpy).toHaveBeenCalledTimes(0);
    expect(getEntitiesBatchSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(getEntitiesBatchSpy.mock.calls.length).toBeLessThanOrEqual(3);

    const byId = new Map(openResult.items.map((item) => [item.thread_id, item]));
    expect(byId.get(openPersonReq.thread_id)?.is_living_linked).toBe(false);
    expect(byId.get(openNarrativeReq.thread_id)?.entity_slug).toBe('arthur-alder');
    expect(byId.get(openNarrativeReq.thread_id)?.is_living_linked).toBe(false);
    expect(byId.get('thr_missing_target')?.is_living_linked).toBe(true);

    // 3. listResearchRequests(all) across mixed statuses + untyped/typed linked sources: bounded waves, 0 getEntity
    listStoreSpy.mockClear();
    countStoreSpy.mockClear();
    getEntitySpy.mockClear();
    getEntitiesBatchSpy.mockClear();

    const allResult = await service.listResearchRequests({ principal: ADMIN_PRINCIPAL });
    expect(listStoreSpy).toHaveBeenCalledWith();
    expect(countStoreSpy).not.toHaveBeenCalled();
    expect(allResult.counts).toEqual({ all: 5, open: 3, in_progress: 1, answered: 1 });
    expect(allResult.items).toHaveLength(5);
    expect(getEntitySpy).toHaveBeenCalledTimes(0);
    expect(getEntitiesBatchSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(getEntitiesBatchSpy.mock.calls.length).toBeLessThanOrEqual(3);

    const allById = new Map(allResult.items.map((item) => [item.thread_id, item]));
    expect(allById.get(claimedLivingReq.thread_id)?.is_living_linked).toBe(true);
    expect(allById.get(claimedLivingReq.thread_id)?.entity_title).toBe('Living relative');
    expect(allById.get(answeredReq.thread_id)?.is_living_linked).toBe(false);

    // 4. Fallback when getEntitiesBatch is absent produces identical results
    const repoWithoutBatch = Object.assign(
      Object.create(Object.getPrototypeOf(ports.repository)),
      ports.repository,
      {
        getEntitiesBatch: undefined,
      }
    );
    const fallbackService = new DiscussionService({
      repository: repoWithoutBatch,
      discussionStore: ports.discussionStore,
      emailSender: ports.emailSender,
      clock: ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
    });
    const fallbackAll = await fallbackService.listResearchRequests({ principal: EDITOR_PRINCIPAL });
    expect(fallbackAll).toEqual(allResult);
  });

  it('emits Outlook 96 DPI XML block and -webkit-text-size-adjust:100% in both living-linked and non-living research completion emails', () => {
    const livingEmail = renderResearchCompletionEmail({
      siteOrigin: ORIGIN,
      siteTitle: 'Alder Family Archive',
      archiveMode: 'private',
      recipientName: 'Clara Alder',
      researcherName: 'Thomas Alder',
      entityType: 'person',
      entityId: 'per_living',
      entitySlug: 'maya-alder-living',
      entityTitle: 'Maya Alder',
      threadId: 'thr_dpi_living',
      anchor: {
        kind: 'text_quote',
        field: 'bio_md',
        exact: 'Private quote',
        prefix: '',
        suffix: '',
        revision_id: 1,
      },
      resolutionSummary: 'Sensitive finding for Maya Alder.',
      linkedSources: [{ id: 'src_1', title: 'Private source', kind: 'source' }],
      isLivingLinked: true,
      unsubscribeUrl: buildDiscussionOptOutUrl(ORIGIN, 'tok_living'),
    });

    expect(livingEmail.html).toContain('<o:PixelsPerInch>96</o:PixelsPerInch>');
    expect(livingEmail.html).toContain('-webkit-text-size-adjust:100%');
    // Living-person redaction fence remains intact
    expect(livingEmail.html).not.toContain('Maya Alder');
    expect(livingEmail.html).not.toContain('Private quote');
    expect(livingEmail.html).not.toContain('Private source');

    const nonLivingEmail = renderResearchCompletionEmail({
      siteOrigin: ORIGIN,
      siteTitle: 'Alder Family Archive',
      archiveMode: 'private',
      recipientName: 'Clara Alder',
      researcherName: 'Thomas Alder',
      entityType: 'person',
      entityId: 'per_deceased',
      entitySlug: 'arthur-alder',
      entityTitle: 'Arthur Alder',
      threadId: 'thr_dpi_nonliving',
      anchor: { kind: 'whole_entity', revision_id: 1 },
      resolutionSummary: 'Confirmed 1884 birth year.',
      linkedSources: [{ id: 'src_1910_census', title: '1910 Federal Census', kind: 'source' }],
      isLivingLinked: false,
      unsubscribeUrl: buildDiscussionOptOutUrl(ORIGIN, 'tok_nonliving'),
    });

    expect(nonLivingEmail.html).toContain('<o:PixelsPerInch>96</o:PixelsPerInch>');
    expect(nonLivingEmail.html).toContain('-webkit-text-size-adjust:100%');
    expect(nonLivingEmail.html).toContain('Arthur Alder');
  });

  it('rejects overlong emails, control-character emails, and non-canonical base64url tokens in verifyDiscussionOptOutToken', async () => {
    const nowUnix = 1_780_000_000;

    // 1. Validly signed token whose email exceeds 254 characters -> MALFORMED_TOKEN
    const overLongEmail = `${'a'.repeat(64)}@${'b'.repeat(61)}.${'c'.repeat(61)}.${'d'.repeat(61)}.example`;
    expect(overLongEmail.length).toBeGreaterThan(254);
    const overLongToken = await signDiscussionOptOutToken({
      email: overLongEmail,
      canonicalOrigin: ORIGIN,
      issuedAtUnix: nowUnix,
      sessionSecret: TEST_SECRET,
    });
    expect(
      await verifyDiscussionOptOutToken({
        token: overLongToken,
        expectedOrigin: ORIGIN,
        sessionSecret: TEST_SECRET,
        nowUnixSeconds: nowUnix + 10,
      })
    ).toEqual({ ok: false, code: 'MALFORMED_TOKEN' });

    // 2. Validly signed tokens containing ASCII control characters in email -> MALFORMED_TOKEN
    for (const ctrlEmail of ['clara\x07@example.com', 'clara\r@example.com', 'clara\x7f@example.com']) {
      const ctrlToken = await signDiscussionOptOutToken({
        email: ctrlEmail,
        canonicalOrigin: ORIGIN,
        issuedAtUnix: nowUnix,
        sessionSecret: TEST_SECRET,
      });
      expect(
        await verifyDiscussionOptOutToken({
          token: ctrlToken,
          expectedOrigin: ORIGIN,
          sessionSecret: TEST_SECRET,
          nowUnixSeconds: nowUnix + 10,
        })
      ).toEqual({ ok: false, code: 'MALFORMED_TOKEN' });
    }

    // 3. Non-canonical base64url encodings (padding, standard base64 chars, non-zero trailing bits) -> MALFORMED_TOKEN
    const validToken = await signDiscussionOptOutToken({
      email: VIEWER_PRINCIPAL.email,
      canonicalOrigin: ORIGIN,
      issuedAtUnix: nowUnix,
      sessionSecret: TEST_SECRET,
    });
    const [payloadB64, sigB64] = validToken.split('.') as [string, string];

    // Flip the lowest unused trailing bit of the 43-char base64url HMAC-SHA256 signature
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const lastIdx = alphabet.indexOf(sigB64.slice(-1));
    const nonCanonicalLastChar = alphabet[(lastIdx ^ 1) % alphabet.length]!;
    const nonCanonicalSig = `${sigB64.slice(0, -1)}${nonCanonicalLastChar}`;

    for (const badToken of [
      `${payloadB64}.${sigB64}=`,
      `${payloadB64}==.${sigB64}`,
      `${payloadB64.replace('-', '+')}.${sigB64}+`,
      `${payloadB64}.${sigB64}/`,
      `${payloadB64}.${nonCanonicalSig}`,
    ]) {
      expect(
        await verifyDiscussionOptOutToken({
          token: badToken,
          expectedOrigin: ORIGIN,
          sessionSecret: TEST_SECRET,
          nowUnixSeconds: nowUnix + 10,
        })
      ).toEqual({ ok: false, code: 'MALFORMED_TOKEN' });
    }
  });

  it('uses listLinkedNarrativesForPerson and listThreadsForEntities with trimmed IDs, privacy filtering, stripLivingPortraits, entity_revisions, deterministic ordering, and fallbacks', async () => {
    const { ports } = await seedFixtureArchive();

    // Seed additional narratives covering whitespace-trimmed IDs, non-string JSON values,
    // living_redacted, living person_ids, living event_ids, and living-media threads.
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: {
        author_id: ADMIN_PRINCIPAL.email,
        author_name: ADMIN_PRINCIPAL.display_name,
        author_type: 'human',
      },
      nowIso: '2026-06-05T12:00:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_living_kin',
          expected_parent_revision_id: null,
          summary: 'Seed living relative',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'per_living_kin',
            slug: 'maya-alder',
            full_name: 'Maya Alder',
            given_name: 'Maya',
            surname: 'Alder',
            is_living: true,
            birth_edtf: '1992-05-01',
          },
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'evt_living_reunion',
          expected_parent_revision_id: null,
          summary: 'Seed event with living participant',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'evt_living_reunion',
            type: 'other',
            title: 'Family Reunion',
            date_edtf: '2020-07-04',
            participants: [{ person_id: 'per_living_kin', role: 'attendee' }],
          },
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_living_portrait',
          expected_parent_revision_id: null,
          summary: 'Seed living portrait media',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'med_living_portrait',
            kind: 'portrait',
            title: 'Maya Portrait',
            file: '/media/maya.jpg',
            person_id: 'per_living_kin',
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_clean_subject',
          expected_parent_revision_id: null,
          summary: 'Seed clean deceased narrative by subject_person_id',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_clean_subject',
            slug: 'clean-subject-story',
            title: 'Clean Subject Story',
            subject_person_id: 'per_deceased',
            person_ids: [],
            event_ids: [],
            body_md: 'Long prose body that should not be loaded by listLinkedNarrativesForPerson.',
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_clean_array',
          expected_parent_revision_id: null,
          summary: 'Seed clean deceased narrative by person_ids',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'nar_clean_array',
            slug: 'clean-array-story',
            title: 'Clean Array Story',
            subject_person_id: 12345,
            person_ids: [999, 'per_deceased'],
            event_ids: [],
            body_md: 'Another narrative body.',
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_trimmed_subject',
          expected_parent_revision_id: null,
          summary: 'Seed narrative with whitespace-padded subject_person_id',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_trimmed_subject',
            slug: 'trimmed-subject-story',
            title: 'Trimmed Subject Story',
            subject_person_id: '  per_deceased \t\n',
            person_ids: [],
            event_ids: [],
            body_md: 'Trimmed subject body.',
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_trimmed_array',
          expected_parent_revision_id: null,
          summary: 'Seed narrative with whitespace-padded person_ids entry',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'nar_trimmed_array',
            slug: 'trimmed-array-story',
            title: 'Trimmed Array Story',
            subject_person_id: 12345,
            person_ids: [999, ' \tper_deceased  '],
            event_ids: [],
            body_md: 'Trimmed array body.',
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_redacted',
          expected_parent_revision_id: null,
          summary: 'Seed living_redacted narrative',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'nar_redacted',
            slug: 'redacted-story',
            title: 'Redacted Story',
            subject_person_id: 'per_deceased',
            person_ids: [],
            event_ids: [],
            living_redacted: true,
            body_md: 'Redacted story.',
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_living_event',
          expected_parent_revision_id: null,
          summary: 'Seed narrative linked to living event',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'nar_living_event',
            slug: 'living-event-story',
            title: 'Living Event Story',
            subject_person_id: 'per_deceased',
            person_ids: [],
            event_ids: ['evt_living_reunion'],
            body_md: 'Story referencing a living event.',
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_unrelated',
          expected_parent_revision_id: null,
          summary: 'Seed unrelated narrative',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'nar_unrelated',
            slug: 'unrelated-story',
            title: 'Unrelated Story',
            subject_person_id: 'per_someone_else',
            person_ids: ['per_other'],
            event_ids: [],
            body_md: 'Unrelated body.',
          },
        },
      ],
    });

    const discussionStore = new InMemoryDiscussionStore();
    const viewerActorKey = await deriveUserActorKey(VIEWER_PRINCIPAL.email);
    const mkThread = async (
      threadId: string,
      entityType: 'person' | 'narrative',
      entityId: string,
      createdAt: string,
      anchor:
        | { kind: 'whole_entity'; revision_id: number }
        | {
            kind: 'media_region';
            media_id: string;
            x: number;
            y: number;
            w: number;
            h: number;
            revision_id: number;
          } = {
        kind: 'whole_entity',
        revision_id: 1,
      }
    ) => {
      await discussionStore.createThreadWithOpeningComment({
        thread_id: threadId,
        entity_type: entityType,
        entity_id: entityId,
        revision_id: 1,
        anchor,
        thread_kind: 'comment',
        author_id: VIEWER_PRINCIPAL.email,
        author_key: viewerActorKey,
        author_name: VIEWER_PRINCIPAL.display_name,
        notify_on_complete: false,
        created_at: createdAt,
        opening_comment: {
          comment_id: `cmt_${threadId}`,
          thread_id: threadId,
          author_id: VIEWER_PRINCIPAL.email,
          author_key: viewerActorKey,
          author_name: VIEWER_PRINCIPAL.display_name,
          author_role: 'viewer',
          body_md: `Opening comment for ${threadId}`,
          is_resolution: false,
          created_at: createdAt,
        },
      });
    };

    // Deterministic tie-breaking on identical timestamps + ordering across person & narratives
    await mkThread('thr_b_person', 'person', 'per_deceased', '2026-06-10T10:00:00.000Z');
    await mkThread('thr_a_clean_subject', 'narrative', 'nar_clean_subject', '2026-06-10T10:00:00.000Z');
    await mkThread('thr_c_clean_array', 'narrative', 'nar_clean_array', '2026-06-10T11:00:00.000Z');
    await mkThread('thr_d_living_media', 'narrative', 'nar_clean_array', '2026-06-10T12:00:00.000Z', {
      kind: 'media_region',
      media_id: 'med_living_portrait',
      x: 0.1,
      y: 0.1,
      w: 0.2,
      h: 0.2,
      revision_id: 1,
    });
    await mkThread('thr_e_redacted', 'narrative', 'nar_redacted', '2026-06-10T13:00:00.000Z');
    await mkThread('thr_f_living_event', 'narrative', 'nar_living_event', '2026-06-10T14:00:00.000Z');
    await mkThread('thr_g_trimmed_subject', 'narrative', 'nar_trimmed_subject', '2026-06-10T14:30:00.000Z');
    await mkThread('thr_h_trimmed_array', 'narrative', 'nar_trimmed_array', '2026-06-10T14:45:00.000Z');
    await mkThread('thr_i_unrelated', 'narrative', 'nar_unrelated', '2026-06-10T15:00:00.000Z');

    // 0. Empty entityIds short-circuits on InMemoryDiscussionStore
    expect(await discussionStore.listThreadsForEntities('narrative', [])).toEqual([]);

    const listLinkedSpy = vi.spyOn(ports.repository, 'listLinkedNarrativesForPerson');
    const loadByTypesSpy = vi.spyOn(ports.repository, 'loadActiveEntitiesByTypes');
    const listBatchThreadsSpy = vi.spyOn(discussionStore, 'listThreadsForEntities');

    // 1. Public anonymous mode filters living_redacted, living_event, and living media threads
    const publicService = new DiscussionService({
      repository: ports.repository,
      discussionStore,
      emailSender: ports.emailSender,
      clock: ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
      mode: 'public',
    });

    const publicRes = await publicService.listEntityDiscussions({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: { kind: 'anonymous' },
    });

    expect(listLinkedSpy).toHaveBeenCalledTimes(1);
    expect(loadByTypesSpy).not.toHaveBeenCalled();
    expect(listBatchThreadsSpy).toHaveBeenCalledTimes(1);
    expect(publicRes.threads.map((t) => t.thread_id)).toEqual([
      'thr_a_clean_subject',
      'thr_b_person',
      'thr_c_clean_array',
    ]);
    expect(publicRes.entity_revisions?.['narrative.nar_clean_subject']).toBeTypeOf('number');
    expect(publicRes.entity_revisions?.['narrative.nar_clean_array']).toBeTypeOf('number');
    expect(publicRes.entity_revisions?.['narrative.nar_redacted']).toBeUndefined();
    expect(publicRes.entity_revisions?.['narrative.nar_living_event']).toBeUndefined();
    expect(publicRes.current_revision_id).toBeGreaterThanOrEqual(
      Math.max(
        publicRes.entity_revisions?.['narrative.nar_clean_subject'] ?? 0,
        publicRes.entity_revisions?.['narrative.nar_clean_array'] ?? 0
      )
    );

    // 2. Private authenticated mode with stripLivingPortraits still hides living-media narrative threads
    //    while returning trimmed-ID, living_redacted, and living_event narrative threads.
    const privateService = new DiscussionService({
      repository: ports.repository,
      discussionStore,
      emailSender: ports.emailSender,
      clock: ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
      mode: 'private',
    });

    const privateRes = await privateService.listEntityDiscussions({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: VIEWER_PRINCIPAL,
    });
    expect(privateRes.threads.map((t) => t.thread_id)).toEqual([
      'thr_a_clean_subject',
      'thr_b_person',
      'thr_c_clean_array',
      'thr_e_redacted',
      'thr_f_living_event',
      'thr_g_trimmed_subject',
      'thr_h_trimmed_array',
    ]);

    // 3. Fallback path when optional listLinkedNarrativesForPerson and listThreadsForEntities are omitted
    const fallbackRepo = Object.assign(Object.create(ports.repository), {
      listLinkedNarrativesForPerson: undefined,
    });
    const fallbackDiscussionStore = Object.assign(Object.create(discussionStore), {
      listThreadsForEntities: undefined,
    });
    const fallbackService = new DiscussionService({
      repository: fallbackRepo,
      discussionStore: fallbackDiscussionStore,
      emailSender: ports.emailSender,
      clock: ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
      mode: 'public',
    });

    const fallbackRes = await fallbackService.listEntityDiscussions({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: { kind: 'anonymous' },
    });
    expect(fallbackRes.threads.map((t) => t.thread_id)).toEqual(publicRes.threads.map((t) => t.thread_id));
    expect(fallbackRes.entity_revisions).toEqual(publicRes.entity_revisions);
    expect(fallbackRes.current_revision_id).toBe(publicRes.current_revision_id);
  });

  it('classifies schema-valid living-only and living-named places across discussions, queue, and completion emails', async () => {
    const { ports } = await seedFixtureArchive();

    // Seed schema-valid places (no person_id/person_ids), events, narratives, and a soft-deleted living person.
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: {
        author_id: ADMIN_PRINCIPAL.email,
        author_name: ADMIN_PRINCIPAL.display_name,
        author_type: 'human',
      },
      nowIso: '2026-06-02T12:00:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_deleted_living',
          expected_parent_revision_id: null,
          summary: 'Seed living person to be soft-deleted',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'per_deleted_living',
            slug: 'deleted-living-cousin',
            full_name: 'Sam Alder',
            given_name: 'Sam',
            surname: 'Alder',
            is_living: true,
            birth_edtf: '1998-04-12',
            death_edtf: '',
          },
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'plc_living_county',
          expected_parent_revision_id: null,
          summary: 'Seed living-only ancestor county',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'plc_living_county',
            slug: 'private-maple-county',
            name: 'Private Maple County',
            full_name: 'Private Maple County, Oregon',
            place_type: 'county',
            parent_id: null,
            lat: 44.6,
            lng: -123.1,
          },
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'plc_living_residence',
          expected_parent_revision_id: null,
          summary: 'Seed schema-valid living-only residence place',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'plc_living_residence',
            slug: '1234-private-maple-lane',
            name: '1234 Private Maple Lane',
            full_name: '1234 Private Maple Lane, Private Maple County, Oregon',
            place_type: 'address',
            parent_id: 'plc_living_county',
            lat: 44.61,
            lng: -123.11,
          },
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'plc_living_alt',
          expected_parent_revision_id: null,
          summary: 'Seed schema-valid place referenced only via living alternate_places',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'plc_living_alt',
            slug: '5678-private-birch-court',
            name: '5678 Private Birch Court',
            full_name: '5678 Private Birch Court, Oregon',
            place_type: 'address',
            parent_id: null,
            lat: 44.62,
            lng: -123.12,
          },
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'plc_living_narrative',
          expected_parent_revision_id: null,
          summary: 'Seed schema-valid place referenced only by living narrative',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'plc_living_narrative',
            slug: 'private-studio-loft',
            name: 'Private Studio Loft',
            full_name: 'Private Studio Loft, Oregon',
            place_type: 'address',
            parent_id: null,
            lat: 44.63,
            lng: -123.13,
          },
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'plc_living_named',
          expected_parent_revision_id: null,
          summary: 'Seed standalone place whose name contains living person name',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'plc_living_named',
            slug: 'maya-alder-cottage',
            name: 'Maya Alder Cottage',
            full_name: 'Maya Alder Cottage, Oregon',
            place_type: 'address',
            parent_id: null,
            lat: 44.64,
            lng: -123.14,
          },
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'plc_deleted_living_event',
          expected_parent_revision_id: null,
          summary: 'Seed place referenced only by event with soft-deleted living participant',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'plc_deleted_living_event',
            slug: '900-hidden-pine-way',
            name: '900 Hidden Pine Way',
            full_name: '900 Hidden Pine Way, Oregon',
            place_type: 'address',
            parent_id: null,
            lat: 44.65,
            lng: -123.15,
          },
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'plc_standalone_gazetteer',
          expected_parent_revision_id: null,
          summary: 'Seed standalone historical gazetteer place with zero references',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'plc_standalone_gazetteer',
            slug: 'historic-river-crossing',
            name: 'Historic River Crossing',
            full_name: 'Historic River Crossing, Oregon',
            place_type: 'town',
            parent_id: null,
            lat: 44.55,
            lng: -123.25,
          },
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'plc_deleted_place',
          expected_parent_revision_id: null,
          summary: 'Seed place to be soft-deleted',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'plc_deleted_place',
            slug: 'deleted-place',
            name: 'Deleted Place',
            full_name: 'Deleted Place, Oregon',
            place_type: 'town',
            parent_id: null,
            lat: 44.56,
            lng: -123.26,
          },
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'plc_malformed_place',
          expected_parent_revision_id: null,
          summary: 'Seed malformed place row',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'plc_malformed_place',
            invalid: true,
          },
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'evt_living_residence',
          expected_parent_revision_id: null,
          summary: 'Seed living residence event with alternate_places',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'evt_living_residence',
            title: 'Current Residence',
            scope: 'family',
            event_kind: 'point_event',
            edtf_date: '2024-01-01',
            place_id: 'plc_living_residence',
            alternate_places: [{ place_id: 'plc_living_alt', note: 'Mailing address' }],
            summary: 'Maya moved in.',
            participants: [{ person_id: 'per_living', role: 'resident' }],
          },
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'evt_deleted_living_residence',
          expected_parent_revision_id: null,
          summary: 'Seed event referencing soft-deleted living person',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'evt_deleted_living_residence',
            title: 'Deleted Living Residence',
            scope: 'family',
            event_kind: 'point_event',
            edtf_date: '2023-05-01',
            place_id: 'plc_deleted_living_event',
            summary: 'Private residence.',
            participants: [{ person_id: 'per_deleted_living', role: 'resident' }],
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_living_place_story',
          expected_parent_revision_id: null,
          summary: 'Seed narrative referencing living person and place',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_living_place_story',
            slug: 'studio-notes',
            title: 'Studio Notes',
            body_md: 'Notes about the studio loft.',
            subject_person_id: 'per_living',
            person_ids: ['per_living'],
            place_ids: ['plc_living_narrative'],
            event_ids: [],
            source_ids: [],
          },
        },
      ],
    });

    // Soft-delete per_deleted_living and plc_deleted_place
    const deletedLivingRow = await ports.repository.getEntity('person', 'per_deleted_living');
    const deletedPlaceRow = await ports.repository.getEntity('place', 'plc_deleted_place');
    const deleteResult = await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: {
        author_id: ADMIN_PRINCIPAL.email,
        author_name: ADMIN_PRINCIPAL.display_name,
        author_type: 'human',
      },
      nowIso: '2026-06-02T13:00:00.000Z',
      operations: [
        {
          action: 'delete',
          entity_type: 'person',
          entity_id: 'per_deleted_living',
          expected_parent_revision_id: deletedLivingRow!.current_revision_id,
          summary: 'Soft-delete living person',
          has_primary_source: true,
          before_json: null,
          after_json: null,
          soft_delete: true,
        },
        {
          action: 'delete',
          entity_type: 'place',
          entity_id: 'plc_deleted_place',
          expected_parent_revision_id: deletedPlaceRow!.current_revision_id,
          summary: 'Soft-delete place',
          has_primary_source: true,
          before_json: null,
          after_json: null,
          soft_delete: true,
        },
      ],
    });
    expect(deleteResult.kind).toBe('committed');

    const publicService = new DiscussionService({
      repository: ports.repository,
      discussionStore: ports.discussionStore,
      emailSender: ports.emailSender,
      clock: ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
      mode: 'public',
    });

    // Direct isEntityLivingLinked classification checks
    expect(
      await publicService.isEntityLivingLinked({ entityType: 'place', entityId: 'plc_living_residence' })
    ).toBe(true);
    expect(
      await publicService.isEntityLivingLinked({ entityType: 'place', entityId: 'plc_living_county' })
    ).toBe(true);
    expect(
      await publicService.isEntityLivingLinked({ entityType: 'place', entityId: 'plc_living_alt' })
    ).toBe(true);
    expect(
      await publicService.isEntityLivingLinked({ entityType: 'place', entityId: 'plc_living_narrative' })
    ).toBe(true);
    expect(
      await publicService.isEntityLivingLinked({ entityType: 'place', entityId: 'plc_living_named' })
    ).toBe(true);
    expect(
      await publicService.isEntityLivingLinked({ entityType: 'place', entityId: 'plc_deleted_living_event' })
    ).toBe(true);
    expect(
      await publicService.isEntityLivingLinked({ entityType: 'place', entityId: 'plc_deleted_place' })
    ).toBe(true);
    expect(
      await publicService.isEntityLivingLinked({ entityType: 'place', entityId: 'plc_malformed_place' })
    ).toBe(true);

    // Shared historical place (plc_mill has both evt_deceased and evt_living) & standalone gazetteer remain public
    expect(await publicService.isEntityLivingLinked({ entityType: 'place', entityId: 'plc_mill' })).toBe(
      false
    );
    expect(
      await publicService.isEntityLivingLinked({ entityType: 'place', entityId: 'plc_standalone_gazetteer' })
    ).toBe(false);

    // Create research request threads on living-only places, shared historical place, and standalone place
    const livingResThread = await publicService.createThread({
      entityType: 'place',
      entityId: 'plc_living_residence',
      principal: VIEWER_PRINCIPAL,
      input: {
        thread_kind: 'research_request',
        notify_on_complete: true,
        anchor: {
          kind: 'text_quote',
          field: 'summary',
          exact: 'MARKER_LIVING_PLACE_QUOTE',
          prefix: '',
          suffix: '',
          revision_id: 1,
        },
        body_md: 'Can we verify the current move-in year?',
      },
    });
    await publicService.createThread({
      entityType: 'place',
      entityId: 'plc_living_narrative',
      principal: VIEWER_PRINCIPAL,
      input: {
        thread_kind: 'research_request',
        notify_on_complete: false,
        anchor: { kind: 'whole_entity', revision_id: 1 },
        body_md: 'Check studio loft dates.',
      },
    });
    await publicService.createThread({
      entityType: 'place',
      entityId: 'plc_living_named',
      principal: VIEWER_PRINCIPAL,
      input: {
        thread_kind: 'research_request',
        notify_on_complete: false,
        anchor: { kind: 'whole_entity', revision_id: 1 },
        body_md: 'Check cottage record.',
      },
    });
    const sharedMillThread = await publicService.createThread({
      entityType: 'place',
      entityId: 'plc_mill',
      principal: VIEWER_PRINCIPAL,
      input: {
        thread_kind: 'research_request',
        notify_on_complete: true,
        anchor: { kind: 'whole_entity', revision_id: 1 },
        body_md: 'When was the mill expanded?',
      },
    });
    await publicService.createThread({
      entityType: 'place',
      entityId: 'plc_standalone_gazetteer',
      principal: VIEWER_PRINCIPAL,
      input: {
        thread_kind: 'comment',
        notify_on_complete: false,
        anchor: { kind: 'whole_entity', revision_id: 1 },
        body_md: 'River crossing ferry notes.',
      },
    });

    // Anonymous reads on living-only / living-named places MUST throw 404
    for (const livingPlaceId of [
      'plc_living_residence',
      'plc_living_county',
      'plc_living_alt',
      'plc_living_narrative',
      'plc_living_named',
      'plc_deleted_living_event',
    ]) {
      await expect(
        publicService.listEntityDiscussions({
          entityType: 'place',
          entityId: livingPlaceId,
          principal: { kind: 'anonymous' },
        })
      ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    }

    // Shared historical place and standalone gazetteer remain visible to anonymous callers
    const anonMill = await publicService.listEntityDiscussions({
      entityType: 'place',
      entityId: 'plc_mill',
      principal: { kind: 'anonymous' },
    });
    expect(anonMill.threads.map((t) => t.thread_id)).toEqual([sharedMillThread.thread_id]);

    const anonGazetteer = await publicService.listEntityDiscussions({
      entityType: 'place',
      entityId: 'plc_standalone_gazetteer',
      principal: { kind: 'anonymous' },
    });
    expect(anonGazetteer.threads).toHaveLength(1);

    // Linked-source threads on a deceased person referencing a living-only place (typed & untyped) are hidden anonymously
    await ports.discussionStore.createThreadWithOpeningComment({
      thread_id: 'thr_linked_living_place_typed',
      entity_type: 'person',
      entity_id: 'per_deceased',
      revision_id: 1,
      anchor: { kind: 'whole_entity', revision_id: 1 },
      thread_kind: 'research_request',
      author_id: VIEWER_PRINCIPAL.email,
      author_key: await deriveUserActorKey(VIEWER_PRINCIPAL.email),
      author_name: VIEWER_PRINCIPAL.display_name,
      notify_on_complete: false,
      created_at: '2026-06-05T10:00:00.000Z',
      opening_comment: {
        comment_id: 'cmt_linked_living_place_typed',
        thread_id: 'thr_linked_living_place_typed',
        author_id: VIEWER_PRINCIPAL.email,
        author_key: await deriveUserActorKey(VIEWER_PRINCIPAL.email),
        author_name: VIEWER_PRINCIPAL.display_name,
        author_role: 'viewer',
        body_md: 'Typed living place link.',
        is_resolution: false,
        created_at: '2026-06-05T10:00:00.000Z',
      },
    });
    await ports.discussionStore.completeResearchRequest({
      thread_id: 'thr_linked_living_place_typed',
      resolution_summary: 'Linked typed living place.',
      linked_sources: [{ id: 'plc_living_residence', title: 'Private Residence', kind: 'place' }],
      resolution_comment: {
        comment_id: 'cmt_linked_living_place_typed_res',
        thread_id: 'thr_linked_living_place_typed',
        author_id: EDITOR_PRINCIPAL.email,
        author_key: await deriveUserActorKey(EDITOR_PRINCIPAL.email),
        author_name: EDITOR_PRINCIPAL.display_name,
        author_role: 'editor',
        body_md: 'Linked typed living place.',
        is_resolution: true,
        created_at: '2026-06-05T10:01:00.000Z',
      },
      completed_at: '2026-06-05T10:01:00.000Z',
    });

    await ports.discussionStore.createThreadWithOpeningComment({
      thread_id: 'thr_linked_living_place_untyped',
      entity_type: 'person',
      entity_id: 'per_deceased',
      revision_id: 1,
      anchor: { kind: 'whole_entity', revision_id: 1 },
      thread_kind: 'research_request',
      author_id: VIEWER_PRINCIPAL.email,
      author_key: await deriveUserActorKey(VIEWER_PRINCIPAL.email),
      author_name: VIEWER_PRINCIPAL.display_name,
      notify_on_complete: false,
      created_at: '2026-06-05T10:02:00.000Z',
      opening_comment: {
        comment_id: 'cmt_linked_living_place_untyped',
        thread_id: 'thr_linked_living_place_untyped',
        author_id: VIEWER_PRINCIPAL.email,
        author_key: await deriveUserActorKey(VIEWER_PRINCIPAL.email),
        author_name: VIEWER_PRINCIPAL.display_name,
        author_role: 'viewer',
        body_md: 'Untyped living place link.',
        is_resolution: false,
        created_at: '2026-06-05T10:02:00.000Z',
      },
    });
    await ports.discussionStore.completeResearchRequest({
      thread_id: 'thr_linked_living_place_untyped',
      resolution_summary: 'Linked untyped living place.',
      linked_sources: [{ id: 'plc_living_alt', title: 'Private Birch Court' }],
      resolution_comment: {
        comment_id: 'cmt_linked_living_place_untyped_res',
        thread_id: 'thr_linked_living_place_untyped',
        author_id: EDITOR_PRINCIPAL.email,
        author_key: await deriveUserActorKey(EDITOR_PRINCIPAL.email),
        author_name: EDITOR_PRINCIPAL.display_name,
        author_role: 'editor',
        body_md: 'Linked untyped living place.',
        is_resolution: true,
        created_at: '2026-06-05T10:03:00.000Z',
      },
      completed_at: '2026-06-05T10:03:00.000Z',
    });

    const anonDeceased = await publicService.listEntityDiscussions({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: { kind: 'anonymous' },
    });
    expect(anonDeceased.threads.map((t) => t.thread_id)).not.toContain('thr_linked_living_place_typed');
    expect(anonDeceased.threads.map((t) => t.thread_id)).not.toContain('thr_linked_living_place_untyped');

    // listResearchRequests caches place living classification (at most 1 loadActiveEntitiesByTypes scan)
    const loadByTypesSpy = vi.spyOn(ports.repository, 'loadActiveEntitiesByTypes');
    const queue = await publicService.listResearchRequests({ principal: EDITOR_PRINCIPAL });
    expect(loadByTypesSpy).toHaveBeenCalledTimes(1);
    loadByTypesSpy.mockRestore();

    const byEntityId = new Map(queue.items.map((item) => [item.entity_id, item]));
    expect(byEntityId.get('plc_living_residence')?.is_living_linked).toBe(true);
    expect(byEntityId.get('plc_living_narrative')?.is_living_linked).toBe(true);
    expect(byEntityId.get('plc_living_named')?.is_living_linked).toBe(true);
    expect(byEntityId.get('plc_mill')?.is_living_linked).toBe(false);

    // Completing research request on living-only place sends generic redacted email with opaque entityId link
    const livingComplete = await publicService.completeResearchRequest({
      threadId: livingResThread.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: {
        resolution_summary: 'MARKER_LIVING_PLACE_RESOLUTION',
        linked_sources: [],
        send_email: true,
      },
    });
    expect(livingComplete.email_sent).toBe(true);
    const redactedEmail = ports.emailSender.sentEmails[0]!;
    expect(redactedEmail.subject).toBe(
      'Your family archive research request has an answer — Alder Family Archive'
    );
    for (const secret of [
      '1234 Private Maple Lane',
      '1234-private-maple-lane',
      'MARKER_LIVING_PLACE_QUOTE',
      'MARKER_LIVING_PLACE_RESOLUTION',
    ]) {
      expect(redactedEmail.subject).not.toContain(secret);
      expect(redactedEmail.html).not.toContain(secret);
      expect(redactedEmail.text).not.toContain(secret);
    }
    expect(redactedEmail.text).toContain(
      `${ORIGIN}/place/plc_living_residence?discussion=1&thread=${encodeURIComponent(livingResThread.thread_id)}`
    );

    // Completing research request on shared historical place sends normal non-redacted email
    const millComplete = await publicService.completeResearchRequest({
      threadId: sharedMillThread.thread_id,
      principal: EDITOR_PRINCIPAL,
      requestOrigin: ORIGIN,
      input: {
        resolution_summary: 'Expanded in 1912 according to county records.',
        linked_sources: [],
        send_email: true,
      },
    });
    expect(millComplete.email_sent).toBe(true);
    const publicEmail = ports.emailSender.sentEmails[1]!;
    expect(publicEmail.subject).toContain('Cedar Creek Mill, Oregon');
    expect(publicEmail.text).toContain('Expanded in 1912 according to county records.');
    expect(publicEmail.text).toContain('/place/cedar-creek-mill?discussion=1&thread=');

    // Fallback path when loadActiveEntitiesByTypes is unavailable (uses loadActiveSnapshot)
    const fallbackRepo = Object.assign(
      Object.create(Object.getPrototypeOf(ports.repository)),
      ports.repository,
      { loadActiveEntitiesByTypes: undefined }
    );
    const fallbackService = new DiscussionService({
      repository: fallbackRepo,
      discussionStore: ports.discussionStore,
      emailSender: ports.emailSender,
      clock: ports.clock,
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
      mode: 'public',
    });
    expect(
      await fallbackService.isEntityLivingLinked({ entityType: 'place', entityId: 'plc_living_residence' })
    ).toBe(true);
    expect(await fallbackService.isEntityLivingLinked({ entityType: 'place', entityId: 'plc_mill' })).toBe(
      false
    );
  });

  it('blocks anonymous public HTTP reads and redacts completion emails for living-only places via createKinloomServer', async () => {
    const { ports } = await seedFixtureArchive();
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: {
        author_id: ADMIN_PRINCIPAL.email,
        author_name: ADMIN_PRINCIPAL.display_name,
        author_type: 'human',
      },
      nowIso: '2026-06-03T12:00:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'plc_living_home',
          expected_parent_revision_id: null,
          summary: 'Seed schema-valid living-only home place',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'plc_living_home',
            slug: '1234-private-maple-lane',
            name: '1234 Private Maple Lane',
            full_name: '1234 Private Maple Lane, Oregon',
            place_type: 'address',
            parent_id: null,
            lat: 44.61,
            lng: -123.11,
          },
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'evt_living_home_res',
          expected_parent_revision_id: null,
          summary: 'Seed living residence event',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'evt_living_home_res',
            title: 'Current Residence',
            scope: 'family',
            event_kind: 'point_event',
            edtf_date: '2025-01-01',
            place_id: 'plc_living_home',
            summary: 'Maya residence.',
            participants: [{ person_id: 'per_living', role: 'resident' }],
          },
        },
      ],
    });

    const server = createKinloomServer({
      siteConfig: SITE_CONFIG,
      sessionSecret: TEST_SECRET,
      ports,
      mode: 'public',
    });

    const viewerToken = await signSessionToken({
      secret: TEST_SECRET,
      clock: ports.clock,
      ttlSeconds: 3600,
      payload: VIEWER_PRINCIPAL,
    });
    const editorToken = await signSessionToken({
      secret: TEST_SECRET,
      clock: ports.clock,
      ttlSeconds: 3600,
      payload: EDITOR_PRINCIPAL,
    });

    // 1. Authenticated viewer creates a research request thread on place/plc_living_home
    const createRes = await server.fetch(
      new Request(`${ORIGIN}/api/discussions/place/plc_living_home/threads`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: ORIGIN,
          cookie: `__Host-kinloom_session=${viewerToken}`,
        },
        body: JSON.stringify({
          thread_kind: 'research_request',
          notify_on_complete: true,
          anchor: {
            kind: 'text_quote',
            field: 'summary',
            exact: 'MARKER_LIVING_PLACE_QUOTE',
            prefix: '',
            suffix: '',
            revision_id: 1,
          },
          body_md: 'Please verify move-in year.',
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const createdPayload = (await createRes.json()) as { thread: { thread_id: string } };
    const threadId = createdPayload.thread.thread_id;

    // 2. Unauthenticated public read MUST return 404 and never leak quote
    const anonRes = await server.fetch(new Request(`${ORIGIN}/api/discussions/place/plc_living_home`));
    expect(anonRes.status).toBe(404);
    expect(await anonRes.text()).not.toContain('MARKER_LIVING_PLACE_QUOTE');

    // 3. Complete research request and verify redacted completion email
    const completeRes = await server.fetch(
      new Request(`${ORIGIN}/api/research-requests/${threadId}/complete`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: ORIGIN,
          cookie: `__Host-kinloom_session=${editorToken}`,
        },
        body: JSON.stringify({ resolution_summary: 'MARKER_LIVING_PLACE_RESOLUTION' }),
      })
    );
    expect(completeRes.status).toBe(200);
    expect(ports.emailSender.sentEmails).toHaveLength(1);
    const sent = ports.emailSender.sentEmails[0]!;
    for (const secret of [
      '1234 Private Maple Lane',
      '1234-private-maple-lane',
      'MARKER_LIVING_PLACE_QUOTE',
      'MARKER_LIVING_PLACE_RESOLUTION',
    ]) {
      expect(sent.subject).not.toContain(secret);
      expect(sent.html).not.toContain(secret);
      expect(sent.text).not.toContain(secret);
    }
    expect(sent.text).toContain(`/place/plc_living_home?discussion=1&thread=${encodeURIComponent(threadId)}`);
  });
});
