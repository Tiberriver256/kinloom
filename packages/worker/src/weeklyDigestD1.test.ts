import {
  createWeeklyDigestPlugin,
  type DigestRunRow,
  FixedClock,
  SqlWeeklyDigestStore,
} from '@kinloom/server';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type D1Database,
  D1PluginDatabaseFactory,
  ensureD1SchemaBootstrapped,
  runD1PluginMigrations,
} from './index.js';

describe('SqlWeeklyDigestStore on real Miniflare D1', () => {
  const mf = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response("ok"); } };',
    d1Databases: { DB_DIGEST: 'weekly-digest-sql-store' },
  });

  let db: D1Database;

  beforeAll(async () => {
    db = (await mf.getD1Database('DB_DIGEST')) as unknown as D1Database;
    await ensureD1SchemaBootstrapped(db);
    const plugin = createWeeklyDigestPlugin();
    await runD1PluginMigrations(db, [plugin], new FixedClock('2026-12-06T14:00:00.000Z'));
  });

  afterAll(async () => {
    await mf.dispose();
  });

  it('persists subscribers, runs, leases, delivery state transitions, stale resets, and cron state on D1', async () => {
    const factory = new D1PluginDatabaseFactory(db);
    const pluginDb = factory.forPlugin('kinloom-weekly-digest', 'weekly_digest');
    const store = new SqlWeeklyDigestStore(pluginDb);
    const nowIso = '2026-12-06T14:00:00.000Z';

    // 1. Subscriber CRUD, nonce bump, suppress, delete
    expect(await store.getSubscriber('alice@archive.example.org')).toBeNull();
    const sub1 = await store.upsertSubscriber({
      email: 'Alice@Archive.Example.Org',
      subscribed: true,
      consent_source: 'self_opt_in',
      display_name: 'Alice Jones',
      nowIso,
    });
    expect(sub1.email).toBe('alice@archive.example.org');
    expect(sub1.subscribed).toBe(true);
    expect(sub1.subscription_nonce).toBe(1);

    const sub2 = await store.upsertSubscriber({
      email: 'alice@archive.example.org',
      subscribed: false,
      consent_source: 'self_opt_in',
      bumpNonce: true,
      nowIso: '2026-12-06T14:05:00.000Z',
    });
    expect(sub2.subscribed).toBe(false);
    expect(sub2.subscription_nonce).toBe(2);

    await store.suppressSubscriber('alice@archive.example.org', 'hard_bounce', '2026-12-06T14:10:00.000Z');
    const suppressed = await store.getSubscriber('alice@archive.example.org');
    expect(suppressed?.suppression_reason).toBe('hard_bounce');
    expect((await store.listSubscribers()).length).toBe(1);

    await store.deleteSubscriber('alice@archive.example.org');
    expect(await store.getSubscriber('alice@archive.example.org')).toBeNull();

    // 2. Run creation, active-run conflict, lease acquisition, delivery claiming & status updates
    const run: DigestRunRow = {
      run_id: 'run_d1_001',
      week_key: '2026-W49',
      trigger_kind: 'scheduled',
      triggered_by: null,
      window_start: '2026-11-29T14:00:00.000Z',
      window_end: nowIso,
      status: 'partial',
      lease_owner: null,
      lease_expires_at: null,
      last_heartbeat_at: nowIso,
      tick_count: 0,
      frozen_digest_json: JSON.stringify({
        subject: 'Weekly Update',
        htmlTemplate: '<p>Hi</p>',
        textTemplate: 'Hi',
        includedBatchIds: ['b1'],
      }),
      batch_count: 1,
      recipient_count: 2,
      sent_count: 0,
      failed_count: 0,
      excluded_summary_json: '{}',
      subject: 'Weekly Update',
      error_summary: null,
      started_at: nowIso,
      completed_at: null,
    };

    const created = await store.createRunWithDeliveries({
      run,
      recipientEmails: ['a@archive.example.org', 'b@archive.example.org'],
    });
    expect(created).toEqual({ created: true });
    expect((await store.getActiveRun())?.run_id).toBe('run_d1_001');
    expect((await store.getRunById('run_d1_001'))?.week_key).toBe('2026-W49');

    // Second active run rejected
    const dupActive = await store.createRunWithDeliveries({
      run: { ...run, run_id: 'run_d1_002' },
      recipientEmails: ['a@archive.example.org'],
    });
    expect(dupActive).toEqual({ created: false, reason: 'ACTIVE_RUN_EXISTS' });

    // Lease acquire + contend
    expect(
      await store.acquireOrReclaimRunLease({
        runId: 'run_d1_001',
        leaseOwner: 'owner-1',
        leaseExpiresAt: '2026-12-06T14:05:00.000Z',
        nowIso,
      })
    ).toBe(true);
    expect(
      await store.acquireOrReclaimRunLease({
        runId: 'run_d1_001',
        leaseOwner: 'owner-2',
        leaseExpiresAt: '2026-12-06T14:06:00.000Z',
        nowIso: '2026-12-06T14:01:00.000Z',
      })
    ).toBe(false);

    // Claim deliveries, reconcile stale sending, mark sent & failed, record included batches
    const claimed = await store.claimDeliveriesForChunk({
      runId: 'run_d1_001',
      leaseOwner: 'owner-1',
      chunkIndex: 0,
      limit: 10,
      nowIso,
    });
    expect(claimed.length).toBe(2);

    const resetCount = await store.reconcileStaleSendingDeliveries({
      runId: 'run_d1_001',
      currentLeaseOwner: 'owner-2',
      staleBeforeIso: '2026-12-06T15:00:00.000Z',
      mode: 'reset_transient',
      nowIso: '2026-12-06T15:00:00.000Z',
    });
    expect(resetCount).toBe(2);

    const reclaimed = await store.claimDeliveriesForChunk({
      runId: 'run_d1_001',
      leaseOwner: 'owner-2',
      chunkIndex: 1,
      limit: 10,
      nowIso: '2026-12-06T15:01:00.000Z',
    });
    expect(reclaimed.length).toBe(2);

    await store.markDeliverySent({
      runId: 'run_d1_001',
      email: 'a@archive.example.org',
      messageId: 're_123',
      nowIso: '2026-12-06T15:01:05.000Z',
    });
    await store.markDeliveryFailed({
      runId: 'run_d1_001',
      email: 'b@archive.example.org',
      permanent: true,
      errorCode: 'HARD_BOUNCE',
      errorMessage: 'Mailbox unavailable',
      nextRetryAt: null,
    });
    expect((await store.listDeliveriesForRun('run_d1_001')).length).toBe(2);

    await store.recordIncludedBatches('run_d1_001', ['b1', 'b2'], '2026-12-06T15:01:30.000Z');
    const included = await store.listIncludedBatchIds();
    expect(included.has('b1')).toBe(true);
    expect(included.has('b2')).toBe(true);

    await store.updateRunProgress({
      runId: 'run_d1_001',
      status: 'partial_complete',
      sentCount: 1,
      failedCount: 1,
      errorSummary: '1 failed',
      completedAt: '2026-12-06T15:02:00.000Z',
      clearFrozenSnapshot: true,
      nowIso: '2026-12-06T15:02:00.000Z',
    });
    expect(await store.purgeOldDeliveries('2027-12-06T00:00:00.000Z')).toBeGreaterThanOrEqual(0);
    expect(await store.hasScheduledRunForWeek('2026-W49')).toBe(true);
    expect((await store.getLatestTerminalScheduledRun())?.run_id).toBe('run_d1_001');
    expect((await store.listRecentRuns(5)).length).toBe(1);

    // 3. Cron state upsert & read
    expect(await store.getCronState()).toBeNull();
    await store.upsertCronState({
      last_tick_at: nowIso,
      last_cron_expr: '0 * * * *',
      observed_interval_minutes: 60,
      last_outcome: 'sent',
      last_skip_reason: null,
      next_scheduled_send_utc: '2026-12-13T14:00:00.000Z',
      updated_at: nowIso,
    });
    expect((await store.getCronState())?.observed_interval_minutes).toBe(60);
  });
});
