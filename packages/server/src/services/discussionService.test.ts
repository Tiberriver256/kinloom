import {
  asRevisionId,
  type CallerPrincipal,
  parseKinloomConfig,
  type TransactionalEmailMessage,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { deriveActorKey, deriveUserActorKey } from '../actorKey.js';
import { createInMemoryServerPorts, InMemoryDiscussionStore } from '../adapters/inMemory.js';
import { KinloomHttpError } from '../errors.js';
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

    // Rate limit test with tight limit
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

    // Deep-link URL formatting check across entity kinds
    expect(
      buildDiscussionThreadDeepLink({
        siteOrigin: ORIGIN,
        entityType: 'media',
        entityId: 'med_deceased',
        entitySlug: 'med_deceased',
        threadId: 'thr_123',
        isLivingLinked: false,
      })
    ).toBe(`${ORIGIN}/media/med_deceased?discussion=1&thread=thr_123`);
    expect(asRevisionId(1)).toBe(1);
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
});
