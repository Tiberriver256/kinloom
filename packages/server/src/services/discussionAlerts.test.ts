import {
  type CallerPrincipal,
  type KinloomSiteConfig,
  parseKinloomConfig,
  type TransactionalEmailMessage,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../index.js';
import { DiscussionService } from './discussionService.js';
import {
  buildDiscussionReplyIdempotencyKey,
  buildNewResearchRequestIdempotencyKey,
  renderDiscussionReplyEmail,
  renderNewResearchRequestEmail,
  signDiscussionOptOutToken,
  verifyDiscussionOptOutToken,
} from './researchCompletionEmail.js';

type UserPrincipal = Extract<CallerPrincipal, { kind: 'user' }>;

const ORIGIN = 'https://archive.example.com';
const SECRET = 'test-session-secret-0123456789abcdef';

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder Family',
    gedcomSourceName: 'ALDER_ALERTS_TEST',
  },
});

const ADMIN_USER: UserPrincipal = {
  kind: 'user',
  email: 'eleanor@example.com',
  display_name: 'Eleanor Alder',
  role: 'admin',
};

const EDITOR_USER: UserPrincipal = {
  kind: 'user',
  email: 'thomas@example.com',
  display_name: 'Thomas Alder',
  role: 'editor',
};

const SECOND_EDITOR: UserPrincipal = {
  kind: 'user',
  email: 'helen@example.com',
  display_name: 'Helen Alder',
  role: 'editor',
};

const VIEWER_USER: UserPrincipal = {
  kind: 'user',
  email: 'clara@example.com',
  display_name: 'Clara Alder',
  role: 'viewer',
};

const SECOND_VIEWER: UserPrincipal = {
  kind: 'user',
  email: 'sam@example.com',
  display_name: 'Sam Alder',
  role: 'viewer',
};

async function seedFixture(options?: {
  readonly emailSender?: {
    readonly configured?: boolean;
    readonly sentEmails: TransactionalEmailMessage[];
    sendMagicLink(): Promise<void>;
    sendEmail(msg: TransactionalEmailMessage): Promise<{ messageId: string }>;
  };
  readonly replyAlertCooldownMs?: number;
  readonly researchRequestAlertCooldownMs?: number;
  readonly maxAlertRecipientsPerEvent?: number;
}) {
  const ports = createInMemoryServerPorts(SITE_CONFIG, {
    initialIso: '2026-06-15T12:00:00.000Z',
  });
  const emailSender = options?.emailSender ?? ports.emailSender;

  for (const user of [
    { ...ADMIN_USER, added_at: '2026-01-01T00:00:00.000Z' },
    { ...EDITOR_USER, added_at: '2026-01-02T00:00:00.000Z' },
    { ...SECOND_EDITOR, added_at: '2026-01-03T00:00:00.000Z' },
    { ...VIEWER_USER, added_at: '2026-01-04T00:00:00.000Z' },
    { ...SECOND_VIEWER, added_at: '2026-01-05T00:00:00.000Z' },
  ]) {
    await ports.repository.upsertUser({
      email: user.email,
      display_name: user.display_name,
      role: user.role,
      added_by: ADMIN_USER.email,
      added_at: user.added_at,
      last_login_at: '2026-06-01T00:00:00.000Z',
    });
  }

  await ports.repository.commitAtomicMutations({
    batch_id: null,
    author: {
      author_id: ADMIN_USER.email,
      author_name: ADMIN_USER.display_name,
      author_type: 'human',
    },
    nowIso: '2026-06-01T12:00:00.000Z',
    operations: [
      {
        action: 'create',
        entity_type: 'person',
        entity_id: 'per_arthur',
        expected_parent_revision_id: null,
        summary: 'Seed deceased person',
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
          death_edtf: '1962-11-02',
        },
      },
      {
        action: 'create',
        entity_type: 'person',
        entity_id: 'per_living',
        expected_parent_revision_id: null,
        summary: 'Seed living person',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'per_living',
          slug: 'secret-living-alder',
          full_name: 'Maren Secret Alder',
          given_name: 'Maren',
          surname: 'Alder',
          is_living: true,
          birth_edtf: '1992-05-01',
          death_edtf: '',
        },
      },
    ],
  });

  const service = new DiscussionService({
    repository: ports.repository,
    discussionStore: ports.discussionStore,
    emailSender,
    clock: ports.clock,
    siteConfig: SITE_CONFIG,
    sessionSecret: SECRET,
    replyAlertCooldownMs: options?.replyAlertCooldownMs,
    researchRequestAlertCooldownMs: options?.researchRequestAlertCooldownMs,
    maxAlertRecipientsPerEvent: options?.maxAlertRecipientsPerEvent,
  });

  return {
    service,
    repository: ports.repository,
    discussionStore: ports.discussionStore,
    emailSender,
    clock: ports.clock,
  };
}

describe('DiscussionService event-driven email alerts', () => {
  it('alerts active editors and admins on new research_request, excludes author, skips viewers and opted-out users', async () => {
    const { service, repository, emailSender, clock } = await seedFixture();

    await repository.setUserDiscussionEmailPreferences?.(SECOND_EDITOR.email, {
      research_request_alert_opt_out: true,
    });

    const thread = await service.createThread({
      entityType: 'person',
      entityId: 'per_arthur',
      principal: VIEWER_USER,
      requestOrigin: ORIGIN,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Can someone check the 1910 Cedar Falls census for Arthur?',
        notify_on_complete: true,
      },
    });

    expect(emailSender.sentEmails).toHaveLength(2);
    const recipients = emailSender.sentEmails.map((m) => m.to).sort();
    expect(recipients).toEqual([ADMIN_USER.email, EDITOR_USER.email].sort());

    for (const msg of emailSender.sentEmails) {
      expect(msg.subject).toContain('New research request');
      expect(msg.subject).toContain('Arthur Alder');
      expect(msg.html).toContain(
        `/person/arthur-alder?discussion=1&amp;thread=${encodeURIComponent(thread.thread_id)}`
      );
      expect(msg.text).toContain(
        `/person/arthur-alder?discussion=1&thread=${encodeURIComponent(thread.thread_id)}`
      );
      expect(msg.headers?.['List-Unsubscribe']).toContain('/api/discussions/email-opt-out?token=');
      expect(msg.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
      expect(msg.idempotencyKey).toMatch(
        new RegExp(`^research-request-new-${thread.thread_id}-usr_[a-f0-9]+-v1$`)
      );
    }

    expect(buildNewResearchRequestIdempotencyKey('thr_1', 'abc')).toBe('research-request-new-thr_1-abc-v1');

    // Advance past research request alert cooldown so admin is eligible again
    clock.advanceMs(6 * 60 * 1000);

    // Editor opens a research request -> editor is excluded, only admin receives alert (Helen opted out)
    emailSender.sentEmails.length = 0;
    await service.createThread({
      entityType: 'person',
      entityId: 'per_arthur',
      principal: EDITOR_USER,
      requestOrigin: ORIGIN,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Checking marriage register in Linn County.',
        notify_on_complete: true,
      },
    });
    expect(emailSender.sentEmails.map((m) => m.to)).toEqual([ADMIN_USER.email]);

    // Standard comment thread does NOT trigger new research request alerts
    emailSender.sentEmails.length = 0;
    await service.createThread({
      entityType: 'person',
      entityId: 'per_arthur',
      principal: VIEWER_USER,
      requestOrigin: ORIGIN,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'comment',
        body_md: 'Just a regular comment.',
        notify_on_complete: false,
      },
    });
    expect(emailSender.sentEmails).toHaveLength(0);
  });

  it('alerts thread starter and prior active commenters on reply, deduplicates, excludes reply author, and enforces per-thread cooldown', async () => {
    const { service, repository, emailSender, clock } = await seedFixture({
      replyAlertCooldownMs: 15 * 60 * 1000,
    });

    const thread = await service.createThread({
      entityType: 'person',
      entityId: 'per_arthur',
      principal: VIEWER_USER,
      requestOrigin: ORIGIN,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'comment',
        body_md: 'I remember Arthur worked at the Cedar Falls mill.',
        notify_on_complete: false,
      },
    });
    expect(emailSender.sentEmails).toHaveLength(0);

    // Second viewer replies -> thread starter (Clara) receives alert, reply author (Sam) does not
    const reply1 = await service.addReply({
      threadId: thread.thread_id,
      principal: SECOND_VIEWER,
      requestOrigin: ORIGIN,
      input: { body_md: 'Yes, I have a postcard from 1914.' },
    });
    expect(emailSender.sentEmails).toHaveLength(1);
    expect(emailSender.sentEmails[0]!.to).toBe(VIEWER_USER.email);
    expect(emailSender.sentEmails[0]!.subject).toContain('New reply');
    expect(emailSender.sentEmails[0]!.subject).toContain('Arthur Alder');
    expect(emailSender.sentEmails[0]!.idempotencyKey).toMatch(
      new RegExp(`^discussion-reply-${reply1.comment_id}-usr_[a-f0-9]+-v1$`)
    );
    expect(buildDiscussionReplyIdempotencyKey('cmt_1', 'abc')).toBe('discussion-reply-cmt_1-abc-v1');

    // Rapid second reply 2 minutes later: Clara suppressed by cooldown, Sam receives alert
    clock.advanceMs(2 * 60 * 1000);
    emailSender.sentEmails.length = 0;
    await service.addReply({
      threadId: thread.thread_id,
      principal: EDITOR_USER,
      requestOrigin: ORIGIN,
      input: { body_md: 'Added the 1914 mill payroll record.' },
    });
    expect(emailSender.sentEmails.map((m) => m.to)).toEqual([SECOND_VIEWER.email]);

    // Advance past cooldown (16 minutes), revoke Sam, opt out Thomas -> only Clara receives alert
    clock.advanceMs(16 * 60 * 1000);
    await repository.deleteUser(SECOND_VIEWER.email);
    await repository.setUserDiscussionEmailPreferences?.(EDITOR_USER.email, {
      discussion_reply_email_opt_out: true,
    });

    emailSender.sentEmails.length = 0;
    await service.addReply({
      threadId: thread.thread_id,
      principal: ADMIN_USER,
      requestOrigin: ORIGIN,
      input: { body_md: 'Confirmed the citation.' },
    });
    expect(emailSender.sentEmails.map((m) => m.to)).toEqual([VIEWER_USER.email]);

    // Cooldown is per-thread: another thread immediately alerts Clara
    const thread2 = await service.createThread({
      entityType: 'person',
      entityId: 'per_arthur',
      principal: VIEWER_USER,
      requestOrigin: ORIGIN,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'comment',
        body_md: 'Second thread on Arthur.',
        notify_on_complete: false,
      },
    });
    emailSender.sentEmails.length = 0;
    await service.addReply({
      threadId: thread2.thread_id,
      principal: ADMIN_USER,
      requestOrigin: ORIGIN,
      input: { body_md: 'Reply on second thread.' },
    });
    expect(emailSender.sentEmails.map((m) => m.to)).toEqual([VIEWER_USER.email]);
  });

  it('enforces the living-person redaction fence in both research request alerts and reply alerts', async () => {
    const { service, emailSender } = await seedFixture();

    const livingThread = await service.createThread({
      entityType: 'person',
      entityId: 'per_living',
      principal: VIEWER_USER,
      requestOrigin: ORIGIN,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Secret private question about Maren Secret Alder.',
        notify_on_complete: true,
      },
    });

    expect(emailSender.sentEmails.length).toBeGreaterThan(0);
    for (const msg of emailSender.sentEmails) {
      expect(msg.subject).not.toContain('Maren');
      expect(msg.subject).not.toContain('secret-living-alder');
      expect(msg.html).not.toContain('Maren');
      expect(msg.html).not.toContain('secret-living-alder');
      expect(msg.html).not.toContain('Secret private question');
      expect(msg.text).not.toContain('Maren');
      expect(msg.text).not.toContain('Secret private question');
      expect(msg.text).toContain(
        `/person/per_living?discussion=1&thread=${encodeURIComponent(livingThread.thread_id)}`
      );
    }

    emailSender.sentEmails.length = 0;
    await service.addReply({
      threadId: livingThread.thread_id,
      principal: EDITOR_USER,
      requestOrigin: ORIGIN,
      input: { body_md: 'Private reply mentioning Maren Secret Alder details.' },
    });

    expect(emailSender.sentEmails).toHaveLength(1);
    const replyEmail = emailSender.sentEmails[0]!;
    expect(replyEmail.to).toBe(VIEWER_USER.email);
    expect(replyEmail.subject).not.toContain('Maren');
    expect(replyEmail.html).not.toContain('Maren');
    expect(replyEmail.html).not.toContain('secret-living-alder');
    expect(replyEmail.html).not.toContain('Private reply mentioning');
    expect(replyEmail.text).not.toContain('Maren');
    expect(replyEmail.text).not.toContain('Private reply mentioning');
    expect(replyEmail.text).toContain(
      `/person/per_living?discussion=1&thread=${encodeURIComponent(livingThread.thread_id)}`
    );
  });

  it('scopes one-click opt-out tokens by notification category without affecting other categories', async () => {
    const { service, clock } = await seedFixture();
    const nowUnix = Math.floor(clock.now().getTime() / 1000);

    const replyToken = await signDiscussionOptOutToken({
      email: EDITOR_USER.email,
      canonicalOrigin: ORIGIN,
      issuedAtUnix: nowUnix,
      sessionSecret: SECRET,
      category: 'discussion_reply',
    });
    const verifiedReply = await verifyDiscussionOptOutToken({
      token: replyToken,
      expectedOrigin: ORIGIN,
      sessionSecret: SECRET,
      nowUnixSeconds: nowUnix + 5,
    });
    expect(verifiedReply).toEqual({
      ok: true,
      claims: {
        canonicalOrigin: ORIGIN,
        email: EDITOR_USER.email,
        issuedAtUnix: nowUnix,
        category: 'discussion_reply',
      },
    });

    const appliedReply = await service.applyEmailOptOutToken({
      token: replyToken,
      requestOrigin: ORIGIN,
    });
    expect(appliedReply).toEqual({ opted_out: true, category: 'discussion_reply' });
    expect(await service.getUserPreferences(EDITOR_USER)).toEqual({
      research_email_opt_out: false,
      discussion_reply_email_opt_out: true,
      research_request_alert_opt_out: false,
    });

    const alertToken = await signDiscussionOptOutToken({
      email: EDITOR_USER.email,
      canonicalOrigin: ORIGIN,
      issuedAtUnix: nowUnix,
      sessionSecret: SECRET,
      category: 'research_request_alert',
    });
    const appliedAlert = await service.applyEmailOptOutToken({
      token: alertToken,
      requestOrigin: ORIGIN,
    });
    expect(appliedAlert).toEqual({ opted_out: true, category: 'research_request_alert' });
    expect(await service.getUserPreferences(EDITOR_USER)).toEqual({
      research_email_opt_out: false,
      discussion_reply_email_opt_out: true,
      research_request_alert_opt_out: true,
    });
  });

  it('decouples thread/reply persistence from email delivery errors, releases cooldown on error, and skips cleanly when unconfigured', async () => {
    let failNext = true;
    const delivered: TransactionalEmailMessage[] = [];
    const flakySender = {
      configured: true,
      sentEmails: delivered,
      async sendMagicLink() {},
      async sendEmail(msg: TransactionalEmailMessage) {
        if (failNext) {
          failNext = false;
          throw new Error('Resend 503 outage');
        }
        delivered.push(msg);
        return { messageId: `ok_${delivered.length}` };
      },
    };
    const { service } = await seedFixture({ emailSender: flakySender });

    const thread = await service.createThread({
      entityType: 'person',
      entityId: 'per_arthur',
      principal: VIEWER_USER,
      requestOrigin: ORIGIN,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Testing fault isolation.',
        notify_on_complete: true,
      },
    });
    expect(thread.thread_id).toBeTruthy();
    expect(delivered.length).toBe(2);

    // Reply fails for Clara -> reply still persists AND cooldown is released
    delivered.length = 0;
    failNext = true;
    const reply1 = await service.addReply({
      threadId: thread.thread_id,
      principal: EDITOR_USER,
      requestOrigin: ORIGIN,
      input: { body_md: 'First reply while email is down.' },
    });
    expect(reply1.comment_id).toBeTruthy();
    expect(delivered).toHaveLength(0);

    // Immediate next reply succeeds in emailing Clara because cooldown was released
    const reply2 = await service.addReply({
      threadId: thread.thread_id,
      principal: EDITOR_USER,
      requestOrigin: ORIGIN,
      input: { body_md: 'Second reply after email recovers.' },
    });
    expect(reply2.comment_id).toBeTruthy();
    expect(delivered.map((m) => m.to)).toEqual([VIEWER_USER.email]);

    // Unconfigured emailSender skips cleanly with zero sends
    const unconfiguredSent: TransactionalEmailMessage[] = [];
    const unconfiguredFixture = await seedFixture({
      emailSender: {
        configured: false,
        sentEmails: unconfiguredSent,
        async sendMagicLink() {},
        async sendEmail(msg) {
          unconfiguredSent.push(msg);
          return { messageId: 'should_not_send' };
        },
      },
    });
    const t2 = await unconfiguredFixture.service.createThread({
      entityType: 'person',
      entityId: 'per_arthur',
      principal: VIEWER_USER,
      requestOrigin: ORIGIN,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'No email configured.',
        notify_on_complete: true,
      },
    });
    await unconfiguredFixture.service.addReply({
      threadId: t2.thread_id,
      principal: EDITOR_USER,
      requestOrigin: ORIGIN,
      input: { body_md: 'Reply without email configured.' },
    });
    expect(unconfiguredSent).toHaveLength(0);
  });

  it('fails closed via LivingTextGuard when a research request or reply on a deceased ancestor mentions a living person', async () => {
    const { service, emailSender, clock } = await seedFixture();

    // Opening body on deceased Arthur mentions living person Maren Secret Alder
    await service.createThread({
      entityType: 'person',
      entityId: 'per_arthur',
      principal: VIEWER_USER,
      requestOrigin: ORIGIN,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Maren Secret Alder mentioned she has Arthur’s birth certificate.',
        notify_on_complete: true,
      },
    });

    expect(emailSender.sentEmails.length).toBeGreaterThan(0);
    for (const msg of emailSender.sentEmails) {
      expect(msg.subject).toContain('New family archive research request');
      expect(msg.subject).not.toContain('Arthur Alder');
      expect(msg.html).not.toContain('Maren');
      expect(msg.text).not.toContain('Maren');
      expect(msg.html).not.toContain('birth certificate');
      expect(msg.text).not.toContain('birth certificate');
    }

    // Text-quote anchor mentioning a living person also triggers fail-closed redaction
    clock.advanceMs(6 * 60 * 1000);
    emailSender.sentEmails.length = 0;
    const thread = await service.createThread({
      entityType: 'person',
      entityId: 'per_arthur',
      principal: VIEWER_USER,
      requestOrigin: ORIGIN,
      input: {
        anchor: {
          kind: 'text_quote',
          revision_id: 1,
          field: 'bio',
          exact: 'Maren Secret Alder visited in 2024',
          prefix: '',
          suffix: '',
        },
        thread_kind: 'research_request',
        body_md: 'Please verify this note.',
        notify_on_complete: true,
      },
    });
    expect(emailSender.sentEmails.length).toBeGreaterThan(0);
    for (const msg of emailSender.sentEmails) {
      expect(msg.html).not.toContain('Maren');
      expect(msg.text).not.toContain('Maren');
      expect(msg.html).not.toContain('Please verify this note');
    }

    // Reply mentioning a living person on a deceased ancestor also fails closed
    emailSender.sentEmails.length = 0;
    await service.addReply({
      threadId: thread.thread_id,
      principal: EDITOR_USER,
      requestOrigin: ORIGIN,
      input: {
        body_md: 'I asked Maren Secret Alder and she confirmed the date.',
      },
    });
    expect(emailSender.sentEmails).toHaveLength(1);
    const replyMsg = emailSender.sentEmails[0]!;
    expect(replyMsg.subject).toContain('New reply in a family archive discussion');
    expect(replyMsg.html).not.toContain('Maren');
    expect(replyMsg.text).not.toContain('Maren');
    expect(replyMsg.html).not.toContain('confirmed the date');
  });

  it('schedules alert dispatch via waitUntil without blocking createThread or addReply', async () => {
    let releaseSend!: () => void;
    const sendGate = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    const delivered: TransactionalEmailMessage[] = [];
    const { service } = await seedFixture({
      emailSender: {
        configured: true,
        sentEmails: delivered,
        async sendMagicLink() {},
        async sendEmail(msg) {
          await sendGate;
          delivered.push(msg);
          return { messageId: `msg_${delivered.length}` };
        },
      },
    });

    const pending: Promise<unknown>[] = [];
    const thread = await service.createThread({
      entityType: 'person',
      entityId: 'per_arthur',
      principal: VIEWER_USER,
      requestOrigin: ORIGIN,
      waitUntil: (promise) => {
        pending.push(promise);
      },
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Non-blocking research request.',
        notify_on_complete: true,
      },
    });

    // Returned immediately before sendGate resolved
    expect(thread.thread_id).toBeTruthy();
    expect(pending).toHaveLength(1);
    expect(delivered).toHaveLength(0);

    releaseSend();
    await Promise.all(pending);
    expect(delivered.length).toBeGreaterThan(0);
  });

  it('enforces per-recipient cooldown and fan-out cap on dispatchNewResearchRequestAlerts', async () => {
    const { service, emailSender, clock } = await seedFixture({
      researchRequestAlertCooldownMs: 5 * 60 * 1000,
      maxAlertRecipientsPerEvent: 2,
    });

    // First request hits cap of 2 recipients (out of 3 eligible editors/admins)
    await service.createThread({
      entityType: 'person',
      entityId: 'per_arthur',
      principal: VIEWER_USER,
      requestOrigin: ORIGIN,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'First burst request.',
        notify_on_complete: true,
      },
    });
    expect(emailSender.sentEmails).toHaveLength(2);
    const firstBatchRecipients = new Set(emailSender.sentEmails.map((m) => m.to));

    // Immediate second request suppresses already-alerted recipients within cooldown
    emailSender.sentEmails.length = 0;
    await service.createThread({
      entityType: 'person',
      entityId: 'per_arthur',
      principal: VIEWER_USER,
      requestOrigin: ORIGIN,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Second burst request inside cooldown.',
        notify_on_complete: true,
      },
    });
    for (const msg of emailSender.sentEmails) {
      expect(firstBatchRecipients.has(msg.to)).toBe(false);
    }

    // After cooldown expires, recipients can receive alerts again
    clock.advanceMs(6 * 60 * 1000);
    emailSender.sentEmails.length = 0;
    await service.createThread({
      entityType: 'person',
      entityId: 'per_arthur',
      principal: VIEWER_USER,
      requestOrigin: ORIGIN,
      input: {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'research_request',
        body_md: 'Third request after cooldown.',
        notify_on_complete: true,
      },
    });
    expect(emailSender.sentEmails).toHaveLength(2);
  });

  it('strips CR/LF and control characters from rendered alert email subjects', () => {
    const reqEmail = renderNewResearchRequestEmail({
      siteOrigin: ORIGIN,
      siteTitle: 'Alder\r\nBcc: evil@example.com',
      archiveMode: 'private',
      recipientName: 'Eleanor',
      recipientKey: 'usr_1',
      requesterName: 'Clara',
      entityType: 'person',
      entityId: 'per_arthur',
      entitySlug: 'arthur-alder',
      entityTitle: 'Arthur\r\nInjected\x00Title',
      threadId: 'thr_1',
      anchor: { kind: 'whole_entity', revision_id: 1 },
      openingBodyMd: 'Test body',
      isLivingLinked: false,
      unsubscribeUrl: `${ORIGIN}/api/discussions/email-opt-out?token=abc`,
    });
    expect(reqEmail.subject).not.toMatch(/\p{Cc}/u);

    const replyEmail = renderDiscussionReplyEmail({
      siteOrigin: ORIGIN,
      siteTitle: 'Alder\nArchive',
      archiveMode: 'private',
      recipientName: 'Eleanor',
      recipientKey: 'usr_1',
      replyAuthorName: 'Clara',
      entityType: 'person',
      entityId: 'per_arthur',
      entitySlug: 'arthur-alder',
      entityTitle: 'Arthur\r\nAlder\x07',
      threadId: 'thr_1',
      commentId: 'cmt_1',
      anchor: { kind: 'whole_entity', revision_id: 1 },
      replyBodyMd: 'Reply body',
      isLivingLinked: false,
      unsubscribeUrl: `${ORIGIN}/api/discussions/email-opt-out?token=abc`,
    });
    expect(replyEmail.subject).not.toMatch(/\p{Cc}/u);
  });
});
