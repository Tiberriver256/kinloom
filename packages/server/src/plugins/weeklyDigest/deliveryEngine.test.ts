import type { EmailSender } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import {
  CLOUDFLARE_SEND_CONCURRENCY,
  computeLocalIsoWeekKey,
  type FrozenDigestSnapshot,
  isDueForScheduledDigest,
  processDigestRunChunk,
} from './deliveryEngine.js';
import { type DigestRunRow, InMemoryWeeklyDigestStore } from './store.js';

const HMAC_SECRET = 'delivery-engine-test-hmac-secret-at-least-32-chars';
const SITE_ORIGIN = 'https://archive.example.org/';

function makeSnapshot(overrides: Partial<FrozenDigestSnapshot> = {}): FrozenDigestSnapshot {
  return {
    subject: 'Weekly Family Updates',
    htmlTemplate: '<p>Updates <a href="{{UNSUBSCRIBE_URL}}">Unsubscribe</a></p>',
    textTemplate: 'Updates {{UNSUBSCRIBE_URL}}',
    includedBatchIds: ['batch_1'],
    ...overrides,
  };
}

function makeRun(overrides: Partial<DigestRunRow> = {}): DigestRunRow {
  return {
    run_id: 'run_eng_1',
    week_key: '2026-W49',
    trigger_kind: 'scheduled',
    triggered_by: 'cron',
    window_start: '2026-11-29T14:00:00.000Z',
    window_end: '2026-12-06T14:00:00.000Z',
    status: 'partial',
    lease_owner: null,
    lease_expires_at: null,
    last_heartbeat_at: '2026-12-06T14:00:00.000Z',
    tick_count: 0,
    frozen_digest_json: JSON.stringify(makeSnapshot()),
    batch_count: 1,
    recipient_count: 2,
    sent_count: 0,
    failed_count: 0,
    excluded_summary_json: '{}',
    subject: 'Weekly Family Updates',
    error_summary: null,
    started_at: '2026-12-06T14:00:00.000Z',
    completed_at: null,
    ...overrides,
  };
}

describe('deliveryEngine schedule helpers', () => {
  it('computes ISO week keys and 48-hour catch-up schedule windows accurately across timezones', () => {
    expect(computeLocalIsoWeekKey(new Date('2026-12-06T14:00:00.000Z'), 'America/New_York')).toBe('2026-W49');
    expect(computeLocalIsoWeekKey(new Date('2026-01-01T05:00:00.000Z'), 'UTC')).toBe('2026-W01');

    // Sunday 09:00 America/New_York (14:00 UTC in December) -> due
    const exactDue = isDueForScheduledDigest({
      nowDate: new Date('2026-12-06T14:00:00.000Z'),
      timeZone: 'America/New_York',
      scheduleDayLocal: 'sunday',
      scheduleHourLocal: 9,
    });
    expect(exactDue).toEqual({ due: true, weekKey: '2026-W49' });

    // Tuesday 08:00 America/New_York (47h later) -> still due
    const edgeDue = isDueForScheduledDigest({
      nowDate: new Date('2026-12-08T13:00:00.000Z'),
      timeZone: 'America/New_York',
      scheduleDayLocal: 'sunday',
      scheduleHourLocal: 9,
    });
    expect(edgeDue.due).toBe(true);

    // Tuesday 09:00 America/New_York (48h later) -> outside catch-up window
    const expired = isDueForScheduledDigest({
      nowDate: new Date('2026-12-08T14:00:00.000Z'),
      timeZone: 'America/New_York',
      scheduleDayLocal: 'sunday',
      scheduleHourLocal: 9,
    });
    expect(expired.due).toBe(false);

    // Midnight UTC (tests 24->0 normalization) and unknown day/clamped hour fallback
    const midnight = isDueForScheduledDigest({
      nowDate: new Date('2026-12-06T00:00:00.000Z'),
      timeZone: 'UTC',
      scheduleDayLocal: 'invalid-day',
      scheduleHourLocal: -5,
    });
    expect(midnight.due).toBe(true);
  });
});

describe('processDigestRunChunk', () => {
  it('finalizes runs past the 48-hour resume deadline as partial_complete or failed', async () => {
    const store = new InMemoryWeeklyDigestStore();
    const runWithSent = makeRun({
      run_id: 'run_expired_partial',
      started_at: '2026-12-04T10:00:00.000Z',
    });
    await store.createRunWithDeliveries({
      run: runWithSent,
      recipientEmails: ['alex@example.com', 'steward@example.org'],
    });
    await store.markDeliverySent({
      runId: 'run_expired_partial',
      email: 'alex@example.com',
      messageId: 'm1',
      nowIso: '2026-12-04T10:01:00.000Z',
    });

    const resPartial = await processDigestRunChunk({
      store,
      run: runWithSent,
      provider: 'resend',
      fromEmail: 'updates@archive.example.org',
      fromName: 'Archive Updates',
      siteOrigin: SITE_ORIGIN,
      hmacSecret: HMAC_SECRET,
      leaseOwner: 'cron-1',
      nowDate: new Date('2026-12-06T12:00:00.000Z'),
    });
    expect(resPartial).toEqual({
      acquired: true,
      status: 'partial_complete',
      processedCount: 0,
      sentCount: 1,
      failedCount: 1,
    });

    const runNoneSent = makeRun({
      run_id: 'run_expired_failed',
      week_key: '2026-W50',
      started_at: '2026-12-04T10:00:00.000Z',
    });
    await store.createRunWithDeliveries({
      run: runNoneSent,
      recipientEmails: ['alex@example.com'],
    });
    const resFailed = await processDigestRunChunk({
      store,
      run: runNoneSent,
      provider: 'resend',
      fromEmail: 'updates@archive.example.org',
      fromName: 'Archive Updates',
      siteOrigin: SITE_ORIGIN,
      hmacSecret: HMAC_SECRET,
      leaseOwner: 'cron-2',
      nowDate: new Date('2026-12-06T12:00:00.000Z'),
    });
    expect(resFailed).toEqual({
      acquired: true,
      status: 'failed',
      processedCount: 0,
      sentCount: 0,
      failedCount: 1,
    });
  });

  it('returns acquired:false when another worker holds an active lease, and fails cleanly on invalid/missing frozen snapshot', async () => {
    const store = new InMemoryWeeklyDigestStore();
    const activeRun = makeRun({
      run_id: 'run_locked',
      status: 'running',
      lease_owner: 'other-worker',
      lease_expires_at: '2026-12-06T14:10:00.000Z',
    });
    await store.createRunWithDeliveries({ run: activeRun, recipientEmails: ['alex@example.com'] });

    const lockedRes = await processDigestRunChunk({
      store,
      run: activeRun,
      provider: 'resend',
      fromEmail: 'updates@archive.example.org',
      fromName: 'Archive Updates',
      siteOrigin: SITE_ORIGIN,
      hmacSecret: HMAC_SECRET,
      leaseOwner: 'cron-contender',
      nowDate: new Date('2026-12-06T14:02:00.000Z'),
    });
    expect(lockedRes).toEqual({
      acquired: false,
      status: 'running',
      processedCount: 0,
      sentCount: 0,
      failedCount: 0,
    });

    const badSnapshotStore = new InMemoryWeeklyDigestStore();
    const corruptRun = makeRun({
      run_id: 'run_corrupt',
      frozen_digest_json: '{bad-json',
      recipient_count: 2,
      sent_count: 1,
    });
    await badSnapshotStore.createRunWithDeliveries({
      run: corruptRun,
      recipientEmails: ['alex@example.com', 'steward@example.org'],
    });
    const corruptRes = await processDigestRunChunk({
      store: badSnapshotStore,
      run: corruptRun,
      provider: 'resend',
      fromEmail: 'updates@archive.example.org',
      fromName: 'Archive Updates',
      siteOrigin: SITE_ORIGIN,
      hmacSecret: HMAC_SECRET,
      leaseOwner: 'cron-corrupt',
      nowDate: new Date('2026-12-06T14:02:00.000Z'),
    });
    expect(corruptRes).toEqual({
      acquired: true,
      status: 'failed',
      processedCount: 0,
      sentCount: 1,
      failedCount: 1,
    });
    expect((await badSnapshotStore.getRunById('run_corrupt'))?.error_summary).toBe(
      'Missing frozen digest snapshot'
    );
  });

  it('handles Resend batch outcomes including replyTo, permanent suppression, partial_complete, and all-failed', async () => {
    const store = new InMemoryWeeklyDigestStore();
    await store.upsertSubscriber({
      email: 'alex@example.com',
      subscribed: true,
      consent_source: 'self_opt_in',
      nowIso: '2026-12-01T00:00:00.000Z',
    });
    await store.upsertSubscriber({
      email: 'steward@example.org',
      subscribed: true,
      consent_source: 'self_opt_in',
      nowIso: '2026-12-01T00:00:00.000Z',
    });
    const run = makeRun({ run_id: 'run_resend_mix', recipient_count: 2 });
    await store.createRunWithDeliveries({
      run,
      recipientEmails: ['alex@example.com', 'steward@example.org'],
    });
    // First recipient succeeded in an earlier chunk; second recipient hits HTTP 422 suppression.
    await store.markDeliverySent({
      runId: 'run_resend_mix',
      email: 'alex@example.com',
      messageId: 're_ok_1',
      nowIso: '2026-12-06T14:00:30.000Z',
    });

    const fetch422: typeof fetch = vi.fn(async (_url, init) => {
      const payload = JSON.parse(String(init?.body)) as Array<{ reply_to?: string }>;
      expect(payload[0]?.reply_to).toBe('reply@archive.example.org');
      return new Response('E_RECIPIENT_SUPPRESSED', { status: 422 });
    });

    const mixedRes = await processDigestRunChunk({
      store,
      run,
      provider: 'resend',
      fromEmail: 'updates@archive.example.org',
      fromName: 'Archive Updates',
      replyToEmail: 'reply@archive.example.org',
      siteOrigin: SITE_ORIGIN,
      hmacSecret: HMAC_SECRET,
      resendApiKey: 're_test_123',
      leaseOwner: 'cron-resend-1',
      nowDate: new Date('2026-12-06T14:01:00.000Z'),
      fetchImpl: fetch422,
      sleepImpl: async () => {},
    });
    expect(mixedRes.status).toBe('partial_complete');
    expect(mixedRes.sentCount).toBe(1);
    expect(mixedRes.failedCount).toBe(1);
    expect((await store.getSubscriber('steward@example.org'))?.suppressed_at).not.toBeNull();
    expect([...(await store.listIncludedBatchIds())]).toEqual(['batch_1']);

    // Transient HTTP 503 failure sets retry backoff and keeps run in 'partial'
    const storeTransient = new InMemoryWeeklyDigestStore();
    const runTransient = makeRun({ run_id: 'run_resend_transient', recipient_count: 1 });
    await storeTransient.createRunWithDeliveries({
      run: runTransient,
      recipientEmails: ['alex@example.com'],
    });
    const fetch503: typeof fetch = vi.fn(async () => new Response('upstream busy', { status: 503 }));
    const transientRes = await processDigestRunChunk({
      store: storeTransient,
      run: runTransient,
      provider: 'resend',
      fromEmail: 'updates@archive.example.org',
      fromName: 'Archive Updates',
      siteOrigin: SITE_ORIGIN,
      hmacSecret: HMAC_SECRET,
      resendApiKey: 're_test_123',
      leaseOwner: 'cron-resend-transient',
      nowDate: new Date('2026-12-06T14:01:00.000Z'),
      fetchImpl: fetch503,
      sleepImpl: async () => {},
    });
    expect(transientRes.status).toBe('partial');
    expect(
      (await storeTransient.listDeliveriesForRun('run_resend_transient'))[0]?.next_retry_at
    ).not.toBeNull();

    // All-failed permanent case via HTTP 400 from Resend -> status 'failed', batches NOT recorded
    const storeFail = new InMemoryWeeklyDigestStore();
    const runFail = makeRun({ run_id: 'run_resend_fail', recipient_count: 1 });
    await storeFail.createRunWithDeliveries({ run: runFail, recipientEmails: ['alex@example.com'] });
    const fetch400: typeof fetch = vi.fn(async () => new Response('invalid domain', { status: 400 }));
    const failRes = await processDigestRunChunk({
      store: storeFail,
      run: runFail,
      provider: 'resend',
      fromEmail: 'updates@archive.example.org',
      fromName: 'Archive Updates',
      siteOrigin: SITE_ORIGIN,
      hmacSecret: HMAC_SECRET,
      leaseOwner: 'cron-resend-fail',
      nowDate: new Date('2026-12-06T14:01:00.000Z'),
      fetchImpl: fetch400,
      sleepImpl: async () => {},
    });
    expect(failRes.status).toBe('failed');
    expect(failRes.sentCount).toBe(0);
    expect(failRes.failedCount).toBe(1);
    expect([...(await storeFail.listIncludedBatchIds())]).toEqual([]);
  });

  it('handles cloudflare_email wall-clock budget deferral, missing sendEmail, transient retries, and permanent recipient errors', async () => {
    const store = new InMemoryWeeklyDigestStore();
    const run = makeRun({ run_id: 'run_cf_budget', recipient_count: 2 });
    await store.createRunWithDeliveries({
      run,
      recipientEmails: ['alex@example.com', 'steward@example.org'],
    });

    // First recipient sends, wall clock jumps over budget before second -> deferred -> 'partial'
    let clockMs = 1_000;
    const nowMsImpl = () => {
      const current = clockMs;
      clockMs += 15_000;
      return current;
    };
    const emailSender: EmailSender = {
      sendMagicLink: async () => {},
      sendEmail: async (msg) => {
        expect(msg.replyTo).toBe('reply@archive.example.org');
        return {};
      },
    };
    const budgetRes = await processDigestRunChunk({
      store,
      run,
      provider: 'cloudflare_email',
      fromEmail: 'updates@archive.example.org',
      fromName: 'Archive Updates',
      replyToEmail: 'reply@archive.example.org',
      siteOrigin: SITE_ORIGIN,
      hmacSecret: HMAC_SECRET,
      emailSender,
      leaseOwner: 'cron-cf-1',
      nowDate: new Date('2026-12-06T14:01:00.000Z'),
      wallClockBudgetMs: 20_000,
      nowMsImpl,
    });
    expect(budgetRes.status).toBe('partial');
    expect(budgetRes.sentCount).toBe(1);
    const deferredRow = (await store.listDeliveriesForRun('run_cf_budget')).find(
      (d) => d.email === 'steward@example.org'
    );
    expect(deferredRow?.status).toBe('failed_transient');
    expect(deferredRow?.error_code).toBe('WALL_CLOCK_BUDGET');

    // Transient error on second attempt, then permanent error when emailSender.sendEmail is missing
    const transientSender: EmailSender = {
      sendMagicLink: async () => {},
      sendEmail: async () => {
        throw new Error('temporary network hiccup');
      },
    };
    const retryRes = await processDigestRunChunk({
      store,
      run: (await store.getRunById('run_cf_budget'))!,
      provider: 'cloudflare_email',
      fromEmail: 'updates@archive.example.org',
      fromName: 'Archive Updates',
      siteOrigin: SITE_ORIGIN,
      hmacSecret: HMAC_SECRET,
      emailSender: transientSender,
      leaseOwner: 'cron-cf-2',
      nowDate: new Date('2026-12-06T14:02:00.000Z'),
    });
    expect(retryRes.status).toBe('partial');
    const afterTransient = (await store.listDeliveriesForRun('run_cf_budget')).find(
      (d) => d.email === 'steward@example.org'
    );
    expect(afterTransient?.status).toBe('failed_transient');
    expect(afterTransient?.next_retry_at).not.toBeNull();

    // Missing sendEmail throws permanent 'not configured' error after retry backoff passes
    const missingSenderRes = await processDigestRunChunk({
      store,
      run: (await store.getRunById('run_cf_budget'))!,
      provider: 'cloudflare_email',
      fromEmail: 'updates@archive.example.org',
      fromName: 'Archive Updates',
      siteOrigin: SITE_ORIGIN,
      hmacSecret: HMAC_SECRET,
      emailSender: { sendMagicLink: async () => {} },
      leaseOwner: 'cron-cf-3',
      nowDate: new Date('2026-12-06T16:00:00.000Z'),
    });
    expect(missingSenderRes.status).toBe('partial_complete');
    expect(missingSenderRes.sentCount).toBe(1);
    expect(missingSenderRes.failedCount).toBe(1);
  });

  it('flushes partial Cloudflare Email outcomes via finally when an unexpected error interrupts the loop', async () => {
    const store = new InMemoryWeeklyDigestStore();
    const run = makeRun({ run_id: 'run_cf_finally', recipient_count: 2 });
    await store.createRunWithDeliveries({
      run,
      recipientEmails: ['alex@example.com', 'steward@example.org'],
    });

    let calls = 0;
    const explodingClock = () => {
      calls += 1;
      // 1st call: startWallMs, 2nd call: 1st recipient budget check, 3rd call: 2nd recipient throws unexpectedly
      if (calls === 3) {
        throw new Error('unexpected clock failure');
      }
      return 1_000;
    };
    const emailSender: EmailSender = {
      sendMagicLink: async () => {},
      sendEmail: async () => ({ messageId: 'cf_msg_1' }),
    };

    await expect(
      processDigestRunChunk({
        store,
        run,
        provider: 'cloudflare_email',
        fromEmail: 'updates@archive.example.org',
        fromName: 'Archive Updates',
        siteOrigin: SITE_ORIGIN,
        hmacSecret: HMAC_SECRET,
        emailSender,
        leaseOwner: 'cron-cf-finally',
        nowDate: new Date('2026-12-06T14:01:00.000Z'),
        nowMsImpl: explodingClock,
      })
    ).rejects.toThrow('unexpected clock failure');

    const deliveries = await store.listDeliveriesForRun('run_cf_finally');
    expect(deliveries.find((d) => d.email === 'alex@example.com')?.status).toBe('sent');
    expect(deliveries.find((d) => d.email === 'steward@example.org')?.status).toBe('sending');
  });

  it('strips trailing slashes from siteOrigin without polynomial regex backtracking', async () => {
    const store = new InMemoryWeeklyDigestStore();
    const run = makeRun({ run_id: 'run_trailing_slash', recipient_count: 1 });
    await store.createRunWithDeliveries({
      run,
      recipientEmails: ['alex@example.com'],
    });

    const sentPayloads: Array<{ html: string; headers: Readonly<Record<string, string>> | undefined }> = [];
    const emailSender: EmailSender = {
      sendMagicLink: async () => {},
      sendEmail: async (payload) => {
        sentPayloads.push({ html: payload.html, headers: payload.headers });
        return { messageId: 'cf_msg_slash' };
      },
    };

    const res = await processDigestRunChunk({
      store,
      run,
      provider: 'cloudflare_email',
      fromEmail: 'updates@archive.example.org',
      fromName: 'Archive Updates',
      siteOrigin: `${SITE_ORIGIN}///`,
      hmacSecret: HMAC_SECRET,
      emailSender,
      leaseOwner: 'cron-slash',
      nowDate: new Date('2026-12-06T14:01:00.000Z'),
    });

    expect(res.status).toBe('sent');
    expect(sentPayloads).toHaveLength(1);
    const listUnsub = sentPayloads[0]?.headers?.['List-Unsubscribe'] ?? '';
    expect(listUnsub).toMatch(
      /^<https:\/\/archive\.example\.org\/api\/plugins\/weekly-digest\/unsubscribe\?token=/
    );
    expect(sentPayloads[0]?.html).toContain(
      'https://archive.example.org/api/plugins/weekly-digest/unsubscribe?token='
    );
  });

  it('sends cloudflare_email chunk with bounded concurrency and isolates per-recipient errors', async () => {
    const store = new InMemoryWeeklyDigestStore();
    const recipients = Array.from({ length: 10 }, (_, i) => `member${i}@example.com`);
    const run = makeRun({ run_id: 'run_cf_concurrent', recipient_count: recipients.length });
    await store.createRunWithDeliveries({
      run,
      recipientEmails: recipients,
    });

    let inFlight = 0;
    let maxInFlight = 0;
    const emailSender: EmailSender = {
      sendMagicLink: async () => {},
      sendEmail: async (msg) => {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((resolve) => setTimeout(resolve, 15));
        try {
          if (msg.to === 'member2@example.com') {
            throw new Error('E_RECIPIENT_INVALID: mailbox does not exist');
          }
          if (msg.to === 'member5@example.com') {
            throw new Error('temporary upstream timeout');
          }
          return { messageId: `cf_${msg.to}` };
        } finally {
          inFlight -= 1;
        }
      },
    };

    const res = await processDigestRunChunk({
      store,
      run,
      provider: 'cloudflare_email',
      fromEmail: 'updates@archive.example.org',
      fromName: 'Archive Updates',
      siteOrigin: SITE_ORIGIN,
      hmacSecret: HMAC_SECRET,
      emailSender,
      leaseOwner: 'cron-cf-concurrent',
      nowDate: new Date('2026-12-06T14:01:00.000Z'),
    });

    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(CLOUDFLARE_SEND_CONCURRENCY);
    expect(res.status).toBe('partial');
    expect(res.sentCount).toBe(8);
    expect(res.failedCount).toBe(1);

    const deliveries = await store.listDeliveriesForRun('run_cf_concurrent');
    expect(deliveries.find((d) => d.email === 'member2@example.com')?.status).toBe('failed_permanent');
    expect(deliveries.find((d) => d.email === 'member5@example.com')?.status).toBe('failed_transient');
    expect(deliveries.filter((d) => d.status === 'sent')).toHaveLength(8);
  });

  it('defers excess recipients under WALL_CLOCK_BUDGET and flushes overlapping in-flight sends in finally', async () => {
    // 1. Concurrent budget deferral
    const budgetStore = new InMemoryWeeklyDigestStore();
    const budgetRecipients = Array.from({ length: 6 }, (_, i) => `budget${i}@example.com`);
    const budgetRun = makeRun({
      run_id: 'run_cf_concurrent_budget',
      recipient_count: budgetRecipients.length,
    });
    await budgetStore.createRunWithDeliveries({
      run: budgetRun,
      recipientEmails: budgetRecipients,
    });

    const nowDate = new Date('2026-12-06T14:01:00.000Z');
    let budgetCalls = 0;
    const budgetClock = () => {
      budgetCalls += 1;
      // 1st call: startWallMs, 2nd & 3rd calls: first 2 concurrent sends under budget, 4th+: over budget
      return budgetCalls <= 3 ? 1_000 : 25_000;
    };
    let budgetInFlight = 0;
    let budgetMaxInFlight = 0;
    const budgetRes = await processDigestRunChunk({
      store: budgetStore,
      run: budgetRun,
      provider: 'cloudflare_email',
      fromEmail: 'updates@archive.example.org',
      fromName: 'Archive Updates',
      siteOrigin: SITE_ORIGIN,
      hmacSecret: HMAC_SECRET,
      emailSender: {
        sendMagicLink: async () => {},
        sendEmail: async () => {
          budgetInFlight += 1;
          if (budgetInFlight > budgetMaxInFlight) budgetMaxInFlight = budgetInFlight;
          await new Promise((resolve) => setTimeout(resolve, 15));
          budgetInFlight -= 1;
          return { messageId: 'cf_budget' };
        },
      },
      leaseOwner: 'cron-cf-budget-concurrent',
      nowDate,
      wallClockBudgetMs: 20_000,
      nowMsImpl: budgetClock,
      cloudflareSendConcurrency: 2,
    });

    expect(budgetMaxInFlight).toBe(2);
    expect(budgetRes.status).toBe('partial');
    expect(budgetRes.sentCount).toBe(2);
    const budgetDeliveries = await budgetStore.listDeliveriesForRun('run_cf_concurrent_budget');
    const deferred = budgetDeliveries.filter((d) => d.error_code === 'WALL_CLOCK_BUDGET');
    expect(deferred).toHaveLength(4);
    for (const row of deferred) {
      expect(row.status).toBe('failed_transient');
      expect(row.next_retry_at).toBe(nowDate.toISOString());
    }

    // 2. Unexpected clock error while another send is still in flight flushes completed in-flight send via finally
    const finallyStore = new InMemoryWeeklyDigestStore();
    const finallyRun = makeRun({ run_id: 'run_cf_overlap_finally', recipient_count: 3 });
    await finallyStore.createRunWithDeliveries({
      run: finallyRun,
      recipientEmails: ['slow@example.com', 'fast@example.com', 'boom@example.com'],
    });

    let overlapCalls = 0;
    const overlapClock = () => {
      overlapCalls += 1;
      // 1st: startWallMs, 2nd: slow@example.com, 3rd: fast@example.com, 4th: boom@example.com throws
      if (overlapCalls === 4) {
        throw new Error('overlapping clock failure');
      }
      return 1_000;
    };
    const overlapSender: EmailSender = {
      sendMagicLink: async () => {},
      sendEmail: async (msg) => {
        if (msg.to === 'slow@example.com') {
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
        return { messageId: `cf_${msg.to}` };
      },
    };

    await expect(
      processDigestRunChunk({
        store: finallyStore,
        run: finallyRun,
        provider: 'cloudflare_email',
        fromEmail: 'updates@archive.example.org',
        fromName: 'Archive Updates',
        siteOrigin: SITE_ORIGIN,
        hmacSecret: HMAC_SECRET,
        emailSender: overlapSender,
        leaseOwner: 'cron-cf-overlap-finally',
        nowDate,
        nowMsImpl: overlapClock,
        cloudflareSendConcurrency: 2,
      })
    ).rejects.toThrow('overlapping clock failure');

    const overlapDeliveries = await finallyStore.listDeliveriesForRun('run_cf_overlap_finally');
    expect(overlapDeliveries.find((d) => d.email === 'slow@example.com')?.status).toBe('sent');
    expect(overlapDeliveries.find((d) => d.email === 'fast@example.com')?.status).toBe('sent');
    expect(overlapDeliveries.find((d) => d.email === 'boom@example.com')?.status).toBe('sending');
  });
});
