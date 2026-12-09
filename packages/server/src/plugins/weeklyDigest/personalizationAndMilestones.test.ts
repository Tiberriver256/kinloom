import {
  type CompiledWeeklyDigest,
  compileArchive,
  compileWeeklyDigest,
  KinloomSiteConfigSchema,
  type RawPerson,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { processDigestRunChunk } from './deliveryEngine.js';
import {
  applyRecipientSalutation,
  DISPLAY_NAME_PLACEHOLDER,
  renderWeeklyDigestEmail,
  UNSUBSCRIBE_URL_PLACEHOLDER,
  WEEKLY_DIGEST_HTML_MAX_BYTES,
} from './emailTemplate.js';
import { InMemoryWeeklyDigestStore } from './store.js';

const SITE_CONFIG = KinloomSiteConfigSchema.parse({
  site: {
    id: 'test-family',
    title: 'Jones Family Archive',
    familyName: 'Jones',
    gedcomSourceName: 'KINLOOM_TEST',
    tagline: 'Test archive',
  },
  privacy: { livingCutoffYears: 101 },
});

function makeDigestWithMilestones(milestoneCount: number): CompiledWeeklyDigest {
  const upcomingMilestones = Array.from({ length: milestoneCount }, (_, idx) => ({
    id: `birthday-p-${idx}`,
    category: 'birthday' as const,
    title: `Ancestor ${idx} Birthday ${'X'.repeat(40)}`,
    occurrenceDate: '2026-06-08',
    displayDate: 'Jun 8',
    originYear: 1850 + (idx % 50),
    yearsSince: 176 - (idx % 50),
    canonicalPath: `/person/ancestor-${idx}`,
  }));

  return {
    subject: 'Jones Family Archive Weekly Updates — May 25–Jun 1',
    subjectFallbackUsed: false,
    dateRange: 'May 25–Jun 1',
    windowStart: '2026-05-25T00:00:00.000Z',
    windowEnd: '2026-06-01T00:00:00.000Z',
    isEmpty: false,
    totalSubstantiveItems: 1,
    totalVisibleBullets: 1,
    sections: [
      {
        kind: 'addition',
        heading: 'New People, Places & Photos',
        bullets: [
          {
            id: 'b-1',
            kind: 'addition',
            title: 'Added Sidney Jones birth certificate',
            notes: null,
            attribution: 'Steward Admin',
            authorType: 'human',
            createdAt: '2026-05-30T12:00:00.000Z',
            effectiveAt: '2026-05-30T12:00:00.000Z',
            batchIds: ['batch-1'],
            revisionIds: [1],
            distinctPeopleCount: 1,
            linkedRecords: [
              { entityType: 'person', entityId: 'p-1', label: 'Sidney Jones', path: '/person/sidney-jones' },
            ],
            extraLinkedRecordCount: 0,
          },
        ],
        totalCount: 1,
        overflowCount: 0,
        overflowLabel: null,
        overflowPath: null,
      },
    ],
    includedBatchIds: ['batch-1'],
    excluded_summary: {
      privacy: 0,
      system_seed: 0,
      chore: 0,
      reverted: 0,
      create_delete_cancelled: 0,
      previously_included: 0,
      unreviewed_agent: 0,
      outside_window: 0,
    },
    excluded_items: [],
    held_unreviewed_batches: [],
    duplicate_event_warnings: [],
    upcomingMilestones,
  };
}

describe('Weekly Digest salutation personalization and Upcoming Family Milestones', () => {
  it('preserves {{DISPLAY_NAME}} placeholder, escapes HTML on substitution, and omits cleanly when blank', () => {
    const digest = makeDigestWithMilestones(2);
    const rendered = renderWeeklyDigestEmail(digest, {
      siteOrigin: 'https://archive.example.org',
      siteTitle: 'Jones Family Archive',
      archiveMode: 'public',
      displayName: DISPLAY_NAME_PLACEHOLDER,
      unsubscribeUrl: UNSUBSCRIBE_URL_PLACEHOLDER,
    });

    expect(rendered.html).toContain('Hi {{DISPLAY_NAME}},');
    expect(rendered.text).toContain('Hi {{DISPLAY_NAME}},');
    expect(rendered.html).toContain('Upcoming Family Milestones');
    expect(rendered.text).toContain('UPCOMING FAMILY MILESTONES');

    const withSpecialName = applyRecipientSalutation({
      html: rendered.html,
      text: rendered.text,
      displayName: "O'Connor & <Alex>",
    });
    expect(withSpecialName.html).toContain('Hi O&#39;Connor &amp; &lt;Alex&gt;,');
    expect(withSpecialName.text).toContain("Hi O'Connor & <Alex>,");

    const withoutName = applyRecipientSalutation({
      html: rendered.html,
      text: rendered.text,
      displayName: '   ',
    });
    expect(withoutName.html).not.toContain('data-digest-salutation');
    expect(withoutName.html).not.toContain('Hi ');
    expect(withoutName.text).not.toContain('Hi ');
  });

  it('trims upcoming milestones cleanly to stay under WEEKLY_DIGEST_HTML_MAX_BYTES', () => {
    const digest = makeDigestWithMilestones(25);
    const rendered = renderWeeklyDigestEmail(digest, {
      siteOrigin: 'https://archive.example.org',
      siteTitle: 'Jones Family Archive',
      archiveMode: 'public',
      displayName: DISPLAY_NAME_PLACEHOLDER,
      maxHtmlBytes: 12_000,
    });

    expect(rendered.htmlBytes).toBeLessThan(12_000);
    expect(rendered.htmlBytes).toBeLessThan(WEEKLY_DIGEST_HTML_MAX_BYTES);
    expect(rendered.trimmedCount).toBeGreaterThan(0);
  });

  it('excludes living people from compileWeeklyDigest upcomingMilestones', () => {
    const rawPeople: RawPerson[] = [
      {
        id: 'p-deceased',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'direct',
        birth_edtf: '1884-06-05',
        death_edtf: '1958-10-03',
        portrait_url: null,
      },
      {
        id: 'p-living',
        slug: 'alex-garcia',
        full_name: 'Alex Garcia',
        given_name: 'Alex',
        surname: 'Garcia',
        alt_names: [],
        sex: 'U',
        is_living: true,
        lineage_group: 'direct',
        birth_edtf: '1992-06-06',
        death_edtf: '',
        portrait_url: null,
      },
    ];

    const compiled = compileArchive({
      mode: 'public',
      referenceYear: 2026,
      siteConfig: SITE_CONFIG,
      people: rawPeople,
      events: [],
      places: [],
      sources: [],
      media: [],
      narratives: [],
      kinship: [],
    });

    const digest = compileWeeklyDigest({
      publicBundle: compiled.bundle,
      rawPeople,
      rawEvents: [],
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
      revisions: [],
      batchesById: new Map(),
      windowStart: '2026-05-25T00:00:00.000Z',
      windowEnd: '2026-06-01T00:00:00.000Z',
    });

    expect(digest.upcomingMilestones?.map((m) => m.id)).toEqual(['birthday-p-deceased']);
  });

  it('substitutes display_name in both Resend and Cloudflare Email delivery paths and omits when null', async () => {
    const digest = makeDigestWithMilestones(1);
    const rendered = renderWeeklyDigestEmail(digest, {
      siteOrigin: 'https://archive.example.org',
      siteTitle: 'Jones Family Archive',
      archiveMode: 'public',
      displayName: DISPLAY_NAME_PLACEHOLDER,
      unsubscribeUrl: UNSUBSCRIBE_URL_PLACEHOLDER,
    });
    const snapshotJson = JSON.stringify({
      subject: rendered.subject,
      htmlTemplate: rendered.html,
      textTemplate: rendered.text,
      includedBatchIds: ['batch-1'],
    });
    const nowDate = new Date('2026-06-01T15:00:00.000Z');
    const nowIso = nowDate.toISOString();

    // 1. Resend path
    const resendStore = new InMemoryWeeklyDigestStore();
    await resendStore.upsertSubscriber({
      email: 'named@example.org',
      subscribed: true,
      consent_source: 'self_opt_in',
      display_name: 'Sidney',
      nowIso,
    });
    await resendStore.upsertSubscriber({
      email: 'unnamed@example.org',
      subscribed: true,
      consent_source: 'self_opt_in',
      display_name: null,
      nowIso,
    });
    const resendRun = {
      run_id: 'run-resend',
      week_key: '2026-W22',
      trigger_kind: 'manual' as const,
      triggered_by: 'admin@example.org',
      window_start: '2026-05-25T00:00:00.000Z',
      window_end: '2026-06-01T00:00:00.000Z',
      status: 'running' as const,
      lease_owner: null,
      lease_expires_at: null,
      last_heartbeat_at: null,
      tick_count: 0,
      frozen_digest_json: snapshotJson,
      batch_count: 1,
      recipient_count: 2,
      sent_count: 0,
      failed_count: 0,
      excluded_summary_json: null,
      subject: rendered.subject,
      error_summary: null,
      started_at: nowIso,
      completed_at: null,
    };
    await resendStore.createRunWithDeliveries({
      run: resendRun,
      recipientEmails: ['named@example.org', 'unnamed@example.org'],
    });

    const resendPayloads: { to: string[]; html: string; text: string }[] = [];
    const fetchImpl: typeof fetch = vi.fn(async (_input, init) => {
      const parsed = JSON.parse(String(init?.body ?? '[]')) as {
        to: string[];
        html: string;
        text: string;
      }[];
      resendPayloads.push(...parsed);
      return new Response(JSON.stringify({ data: parsed.map((_, i) => ({ id: `msg-${i}` })) }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    await processDigestRunChunk({
      store: resendStore,
      run: resendRun,
      provider: 'resend',
      fromEmail: 'digest@example.org',
      fromName: 'Jones Family Archive',
      siteOrigin: 'https://archive.example.org',
      hmacSecret: 'test-hmac-secret-0123456789',
      resendApiKey: 're_test_1234567890',
      leaseOwner: 'test-resend',
      nowDate,
      fetchImpl,
    });

    const resendNamed = resendPayloads.find((p) => p.to.includes('named@example.org'));
    const resendUnnamed = resendPayloads.find((p) => p.to.includes('unnamed@example.org'));
    expect(resendNamed?.html).toContain('Hi Sidney,');
    expect(resendNamed?.text).toContain('Hi Sidney,');
    expect(resendUnnamed?.html).not.toContain('data-digest-salutation');
    expect(resendUnnamed?.text).not.toContain('Hi ');

    // 2. Cloudflare Email path
    const cfStore = new InMemoryWeeklyDigestStore();
    await cfStore.upsertSubscriber({
      email: 'named@example.org',
      subscribed: true,
      consent_source: 'self_opt_in',
      display_name: 'Zhang Wei',
      nowIso,
    });
    await cfStore.upsertSubscriber({
      email: 'unnamed@example.org',
      subscribed: true,
      consent_source: 'self_opt_in',
      display_name: null,
      nowIso,
    });
    const cfRun = {
      ...resendRun,
      run_id: 'run-cf',
    };
    await cfStore.createRunWithDeliveries({
      run: cfRun,
      recipientEmails: ['named@example.org', 'unnamed@example.org'],
    });

    const cfSent: { to: string; html: string; text: string }[] = [];
    await processDigestRunChunk({
      store: cfStore,
      run: cfRun,
      provider: 'cloudflare_email',
      fromEmail: 'digest@example.org',
      fromName: 'Jones Family Archive',
      siteOrigin: 'https://archive.example.org',
      hmacSecret: 'test-hmac-secret-0123456789',
      emailSender: {
        async sendMagicLink() {},
        async sendEmail(msg) {
          cfSent.push({ to: msg.to, html: msg.html, text: msg.text });
          return { messageId: `cf-${msg.to}` };
        },
      },
      leaseOwner: 'test-cf',
      nowDate,
    });

    const cfNamed = cfSent.find((p) => p.to === 'named@example.org');
    const cfUnnamed = cfSent.find((p) => p.to === 'unnamed@example.org');
    expect(cfNamed?.html).toContain('Hi Zhang Wei,');
    expect(cfNamed?.text).toContain('Hi Zhang Wei,');
    expect(cfUnnamed?.html).not.toContain('data-digest-salutation');
    expect(cfUnnamed?.text).not.toContain('Hi ');
  });
});
