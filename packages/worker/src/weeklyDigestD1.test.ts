import {
  asBatchId,
  type EmailSender,
  type PluginDatabasePort,
  type PluginSqlRunResult,
  type PluginSqlStatement,
  type PluginSqlValue,
  parseKinloomConfig,
} from '@kinloom/core';
import {
  createInMemoryServerPorts,
  createWeeklyDigestPlugin,
  type DigestRunRow,
  FixedClock,
  processDigestRunChunk,
  SqlWeeklyDigestStore,
  WEEKLY_DIGEST_PLUGIN_ID,
} from '@kinloom/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type D1Database,
  D1PluginDatabaseFactory,
  ensureD1SchemaBootstrapped,
  runD1PluginMigrations,
} from './index.js';
import { createMiniflareWorker } from './testing/createMiniflareWorker.js';

describe('SqlWeeklyDigestStore on real Miniflare D1', () => {
  const mf = createMiniflareWorker({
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
    const cron2 = await store.getCronState();
    expect(cron2?.observed_interval_minutes).toBe(60);
  });

  it('bounds D1 round-trips and status aggregation rows for Resend and Cloudflare Email chunks', async () => {
    const factory = new D1PluginDatabaseFactory(db);
    const rawPort = factory.forPlugin('kinloom-weekly-digest', 'weekly_digest');

    let roundTrips = 0;
    let maxStatusQueryRows = 0;
    const countingPort: PluginDatabasePort = {
      adapterKind: rawPort.adapterKind,
      namespace: rawPort.namespace,
      async query<T>(
        sql: string,
        params: readonly PluginSqlValue[],
        parseRow: (raw: Record<string, unknown>) => T
      ): Promise<readonly T[]> {
        roundTrips += 1;
        const rows = await rawPort.query(sql, params, parseRow);
        if (sql.includes('GROUP BY status')) {
          maxStatusQueryRows = Math.max(maxStatusQueryRows, rows.length);
        }
        return rows;
      },
      async first<T>(
        sql: string,
        params: readonly PluginSqlValue[],
        parseRow: (raw: Record<string, unknown>) => T
      ): Promise<T | null> {
        roundTrips += 1;
        return rawPort.first(sql, params, parseRow);
      },
      async run(sql: string, params?: readonly PluginSqlValue[]): Promise<PluginSqlRunResult> {
        roundTrips += 1;
        return rawPort.run(sql, params);
      },
      async batch(statements: readonly PluginSqlStatement[]): Promise<readonly PluginSqlRunResult[]> {
        roundTrips += 1;
        return rawPort.batch(statements);
      },
    };

    const store = new SqlWeeklyDigestStore(countingPort);
    const nowIso = '2026-12-07T14:00:00.000Z';
    const hmacSecret = 'd1-round-trip-regression-test-secret-32-chars';
    const snapshot = JSON.stringify({
      subject: 'Weekly Update',
      htmlTemplate: '<p>Updates <a href="{{UNSUBSCRIBE_URL}}">Unsubscribe</a></p>',
      textTemplate: 'Updates {{UNSUBSCRIBE_URL}}',
      includedBatchIds: ['batch_rt_1'],
    });
    const okResendFetch: typeof fetch = async (_url, init) => {
      const payload = JSON.parse(String(init?.body)) as unknown[];
      return new Response(JSON.stringify({ data: payload.map((_, idx) => ({ id: `re_rt_${idx}` })) }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    // 1. 50-recipient Resend chunk: <= 10 D1 round-trips (expected 9) and <= 5 aggregate rows
    const emails50 = Array.from({ length: 50 }, (_, i) => `r50-${String(i).padStart(3, '0')}@example.com`);
    await rawPort.batch(
      emails50.map((email) => ({
        sql: `INSERT OR REPLACE INTO plugin_weekly_digest_subscribers (
          email, subscribed, consent_source, subscription_nonce, updated_at
        ) VALUES (?, 1, 'self_opt_in', 1, ?)`,
        params: [email, nowIso],
      }))
    );
    const run50: DigestRunRow = {
      run_id: 'run_d1_rt_50',
      week_key: '2026-W50',
      trigger_kind: 'manual',
      triggered_by: 'admin',
      window_start: '2026-11-30T14:00:00.000Z',
      window_end: nowIso,
      status: 'partial',
      lease_owner: null,
      lease_expires_at: null,
      last_heartbeat_at: nowIso,
      tick_count: 0,
      frozen_digest_json: snapshot,
      batch_count: 1,
      recipient_count: 50,
      sent_count: 0,
      failed_count: 0,
      excluded_summary_json: '{}',
      subject: 'Weekly Update',
      error_summary: null,
      started_at: nowIso,
      completed_at: null,
    };
    await store.createRunWithDeliveries({ run: run50, recipientEmails: emails50 });

    roundTrips = 0;
    maxStatusQueryRows = 0;
    const res50 = await processDigestRunChunk({
      store,
      run: run50,
      provider: 'resend',
      fromEmail: 'updates@archive.example.org',
      fromName: 'Archive Updates',
      siteOrigin: 'https://archive.example.org',
      hmacSecret,
      resendApiKey: 're_test_key',
      leaseOwner: 'worker-rt-50',
      nowDate: new Date(nowIso),
      fetchImpl: okResendFetch,
      sleepImpl: async () => {},
    });
    expect(res50.status).toBe('sent');
    expect(res50.sentCount).toBe(50);
    expect(res50.failedCount).toBe(0);
    expect(roundTrips).toBeLessThanOrEqual(10);
    expect(roundTrips).toBe(9);
    expect(maxStatusQueryRows).toBeLessThanOrEqual(5);

    // 2. 100-recipient Resend run across two chunks: <= 20 total D1 round-trips
    const emails100 = Array.from({ length: 100 }, (_, i) => `r100-${String(i).padStart(3, '0')}@example.com`);
    await rawPort.batch(
      emails100.map((email) => ({
        sql: `INSERT OR REPLACE INTO plugin_weekly_digest_subscribers (
          email, subscribed, consent_source, subscription_nonce, updated_at
        ) VALUES (?, 1, 'self_opt_in', 1, ?)`,
        params: [email, nowIso],
      }))
    );
    const run100: DigestRunRow = {
      ...run50,
      run_id: 'run_d1_rt_100',
      recipient_count: 100,
    };
    await store.createRunWithDeliveries({ run: run100, recipientEmails: emails100 });

    roundTrips = 0;
    maxStatusQueryRows = 0;
    const res100Chunk1 = await processDigestRunChunk({
      store,
      run: run100,
      provider: 'resend',
      fromEmail: 'updates@archive.example.org',
      fromName: 'Archive Updates',
      siteOrigin: 'https://archive.example.org',
      hmacSecret,
      resendApiKey: 're_test_key',
      leaseOwner: 'worker-rt-100-1',
      nowDate: new Date(nowIso),
      fetchImpl: okResendFetch,
      sleepImpl: async () => {},
    });
    expect(res100Chunk1.status).toBe('partial');
    expect(res100Chunk1.sentCount).toBe(50);
    const run100AfterChunk1 = (await rawPort.first<Record<string, unknown>>(
      'SELECT * FROM plugin_weekly_digest_runs WHERE run_id = ?',
      ['run_d1_rt_100'],
      (r) => r
    )) as unknown as DigestRunRow;
    const res100Chunk2 = await processDigestRunChunk({
      store,
      run: run100AfterChunk1,
      provider: 'resend',
      fromEmail: 'updates@archive.example.org',
      fromName: 'Archive Updates',
      siteOrigin: 'https://archive.example.org',
      hmacSecret,
      resendApiKey: 're_test_key',
      leaseOwner: 'worker-rt-100-2',
      nowDate: new Date('2026-12-07T14:01:00.000Z'),
      fetchImpl: okResendFetch,
      sleepImpl: async () => {},
    });
    expect(res100Chunk2.status).toBe('sent');
    expect(res100Chunk2.sentCount).toBe(100);
    expect(res100Chunk2.failedCount).toBe(0);
    expect(roundTrips).toBeLessThanOrEqual(20);
    expect(roundTrips).toBe(18);
    expect(maxStatusQueryRows).toBeLessThanOrEqual(5);

    // 3. 10-recipient Cloudflare Email chunk: <= 10 D1 round-trips (expected 9)
    const emails10 = Array.from({ length: 10 }, (_, i) => `cf10-${String(i).padStart(2, '0')}@example.com`);
    const run10: DigestRunRow = {
      ...run50,
      run_id: 'run_d1_rt_cf10',
      recipient_count: 10,
    };
    await store.createRunWithDeliveries({ run: run10, recipientEmails: emails10 });

    const emailSender: EmailSender = {
      sendMagicLink: async () => {},
      sendEmail: async () => ({ messageId: 'cf_rt_ok' }),
    };

    roundTrips = 0;
    maxStatusQueryRows = 0;
    const res10 = await processDigestRunChunk({
      store,
      run: run10,
      provider: 'cloudflare_email',
      fromEmail: 'updates@archive.example.org',
      fromName: 'Archive Updates',
      siteOrigin: 'https://archive.example.org',
      hmacSecret,
      emailSender,
      leaseOwner: 'worker-rt-cf10',
      nowDate: new Date(nowIso),
    });
    expect(res10.status).toBe('sent');
    expect(res10.sentCount).toBe(10);
    expect(res10.failedCount).toBe(0);
    expect(roundTrips).toBeLessThanOrEqual(10);
    expect(roundTrips).toBe(9);
    expect(maxStatusQueryRows).toBeLessThanOrEqual(5);
  });

  it('instruments D1 query counts and runtime for filtered included-batch lookups and quiet vs active weeks', async () => {
    const factory = new D1PluginDatabaseFactory(db);
    const rawPort = factory.forPlugin('kinloom-weekly-digest', 'weekly_digest');

    const nowIso = '2026-12-13T14:00:00.000Z';
    const seedStore = new SqlWeeklyDigestStore(rawPort);
    const histRun: DigestRunRow = {
      run_id: 'run_d1_hist_seed',
      week_key: '2026-W48',
      trigger_kind: 'scheduled',
      triggered_by: 'cron',
      window_start: '2026-11-22T14:00:00.000Z',
      window_end: '2026-11-29T14:00:00.000Z',
      status: 'sent',
      lease_owner: null,
      lease_expires_at: null,
      last_heartbeat_at: '2026-11-29T14:00:00.000Z',
      tick_count: 1,
      frozen_digest_json: null,
      batch_count: 200,
      recipient_count: 1,
      sent_count: 1,
      failed_count: 0,
      excluded_summary_json: '{}',
      subject: 'Weekly Archive Updates — Nov 22 – Nov 29, 2026',
      error_summary: null,
      started_at: '2026-11-29T14:00:00.000Z',
      completed_at: '2026-11-29T14:00:00.000Z',
    };
    await seedStore.createRunWithDeliveries({ run: histRun, recipientEmails: [] });

    const historicalBatchIds = Array.from(
      { length: 200 },
      (_, i) => `hist_batch_${String(i).padStart(3, '0')}`
    );
    for (let offset = 0; offset < historicalBatchIds.length; offset += 50) {
      await seedStore.recordIncludedBatches(
        histRun.run_id,
        historicalBatchIds.slice(offset, offset + 50),
        '2026-11-29T14:00:00.000Z'
      );
    }

    interface RecordedQuery {
      readonly sql: string;
      readonly paramCount: number;
      readonly rowCount: number;
    }
    const queries: RecordedQuery[] = [];
    const instrumentedPort: PluginDatabasePort = {
      adapterKind: rawPort.adapterKind,
      namespace: rawPort.namespace,
      async query<T>(
        sql: string,
        params: readonly PluginSqlValue[],
        parseRow: (raw: Record<string, unknown>) => T
      ): Promise<readonly T[]> {
        const rows = await rawPort.query(sql, params, parseRow);
        queries.push({ sql, paramCount: params.length, rowCount: rows.length });
        return rows;
      },
      async first<T>(
        sql: string,
        params: readonly PluginSqlValue[],
        parseRow: (raw: Record<string, unknown>) => T
      ): Promise<T | null> {
        const row = await rawPort.first(sql, params, parseRow);
        queries.push({ sql, paramCount: params.length, rowCount: row ? 1 : 0 });
        return row;
      },
      async run(sql: string, params?: readonly PluginSqlValue[]): Promise<PluginSqlRunResult> {
        queries.push({ sql, paramCount: params?.length ?? 0, rowCount: 0 });
        return rawPort.run(sql, params);
      },
      async batch(statements: readonly PluginSqlStatement[]): Promise<readonly PluginSqlRunResult[]> {
        queries.push({ sql: `BATCH(${statements.length})`, paramCount: statements.length, rowCount: 0 });
        return rawPort.batch(statements);
      },
    };
    const instrumentedStore = new SqlWeeklyDigestStore(instrumentedPort);

    // 1. Empty array -> 0 D1 queries
    queries.length = 0;
    expect([...(await instrumentedStore.listIncludedBatchIds([]))]).toEqual([]);
    expect(queries.length).toBe(0);

    // 2. Filtered lookup against 200 historical rows -> 1 indexed WHERE batch_id IN (...) query reading 2 rows
    queries.length = 0;
    const tFilteredStart = performance.now();
    const filtered = await instrumentedStore.listIncludedBatchIds([
      'hist_batch_005',
      'hist_batch_150',
      'window_new_001',
    ]);
    const filteredDurationMs = performance.now() - tFilteredStart;
    expect([...filtered].toSorted()).toEqual(['hist_batch_005', 'hist_batch_150']);
    expect(queries.length).toBe(1);
    expect(queries[0]?.sql).toContain('WHERE batch_id IN (?, ?, ?)');
    expect(queries[0]?.rowCount).toBe(2);
    expect(filteredDurationMs).toBeGreaterThanOrEqual(0);

    // 3. Quiet-week onScheduled vs active-week onScheduled backed by real Miniflare D1
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'The Jones Family Archive',
        familyName: 'Jones Family',
        gedcomSourceName: 'JONES_D1_BENCH',
      },
    });
    const basePorts = createInMemoryServerPorts(siteConfig, { initialIso: nowIso });
    await basePorts.pluginSettingsStore?.savePluginSettings({
      pluginId: WEEKLY_DIGEST_PLUGIN_ID,
      values: {
        enabled: true,
        delivery_provider: 'cloudflare_email',
        schedule_timezone: 'America/New_York',
        schedule_day_local: 'sunday',
        schedule_hour_local: 9,
        from_name: 'The Jones Family Archive',
        from_email: 'updates@archive.example.org',
      },
      secretMutations: [
        {
          key: 'unsubscribe_hmac_secret',
          action: 'set',
          value: 'd1-bench-hmac-secret-at-least-32-chars',
        },
      ],
      updatedBy: 'admin@archive.example.org',
      updatedAt: nowIso,
    });

    let snapshotLoads = 0;
    const origLoadActiveSnapshot = basePorts.repository.loadActiveSnapshot.bind(basePorts.repository);
    basePorts.repository.loadActiveSnapshot = async () => {
      snapshotLoads += 1;
      return origLoadActiveSnapshot();
    };
    let quietTargetedLoads = 0;
    const origQuietLoadByTypes = basePorts.repository.loadActiveEntitiesByTypes?.bind(basePorts.repository);
    if (origQuietLoadByTypes) {
      basePorts.repository.loadActiveEntitiesByTypes = async (types) => {
        quietTargetedLoads += 1;
        return origQuietLoadByTypes(types);
      };
    }

    const plugin = createWeeklyDigestPlugin({
      siteOrigin: 'https://archive.example.org',
      storeOverride: instrumentedStore,
    });

    // Quiet week (0 revisions in window)
    queries.length = 0;
    snapshotLoads = 0;
    const tQuietStart = performance.now();
    await plugin.onScheduled?.({
      cron: '0 * * * *',
      scheduledTime: basePorts.clock.now().getTime(),
      siteConfig,
      mode: 'private',
      ports: basePorts,
    });
    const quietDurationMs = performance.now() - tQuietStart;
    const quietIncludedQueries = queries.filter((q) =>
      q.sql.includes('plugin_weekly_digest_included_batches')
    );
    expect(snapshotLoads).toBe(0);
    expect(quietTargetedLoads).toBe(0);
    expect(quietIncludedQueries.length).toBe(0);
    expect(quietDurationMs).toBeGreaterThanOrEqual(0);

    // Active week (next Sunday, 1 revision referencing window_new_001)
    const activeIso = '2026-12-20T14:00:00.000Z';
    const activePorts = createInMemoryServerPorts(siteConfig, { initialIso: activeIso });
    await activePorts.pluginSettingsStore?.savePluginSettings({
      pluginId: WEEKLY_DIGEST_PLUGIN_ID,
      values: {
        enabled: true,
        delivery_provider: 'cloudflare_email',
        schedule_timezone: 'America/New_York',
        schedule_day_local: 'sunday',
        schedule_hour_local: 9,
        from_name: 'The Jones Family Archive',
        from_email: 'updates@archive.example.org',
      },
      secretMutations: [
        {
          key: 'unsubscribe_hmac_secret',
          action: 'set',
          value: 'd1-bench-hmac-secret-at-least-32-chars',
        },
      ],
      updatedBy: 'admin@archive.example.org',
      updatedAt: activeIso,
    });
    await activePorts.repository.commitAtomicMutations({
      batch_id: asBatchId('window_new_001'),
      author: {
        author_id: 'admin@archive.example.org',
        author_name: 'Archive Admin',
        author_type: 'human',
      },
      nowIso: activeIso,
      batchMetadata: {
        change_kind: 'addition',
        title: 'Added Sidney Jones from 1900 census',
        include_in_digest: true,
      },
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_sidney_d1_bench',
          expected_parent_revision_id: null,
          summary: 'addition: Added Sidney Jones from 1900 census',
          has_primary_source: true,
          change_kind: 'addition',
          include_in_digest: true,
          before_json: null,
          after_json: {
            id: 'per_sidney_d1_bench',
            slug: 'sidney-jones-d1',
            full_name: 'Sidney Jones',
            given_name: 'Sidney',
            surname: 'Jones',
            alt_names: [],
            sex: 'M',
            is_living: false,
            birth_edtf: '1880-01-01',
            death_edtf: '1950-01-01',
          },
        },
      ],
    });

    let activeSnapshotLoads = 0;
    const origActiveLoadSnapshot = activePorts.repository.loadActiveSnapshot.bind(activePorts.repository);
    activePorts.repository.loadActiveSnapshot = async () => {
      activeSnapshotLoads += 1;
      return origActiveLoadSnapshot();
    };
    let activeTargetedLoads = 0;
    let activeTargetedTypes: readonly string[] = [];
    const origActiveLoadByTypes = activePorts.repository.loadActiveEntitiesByTypes?.bind(
      activePorts.repository
    );
    if (origActiveLoadByTypes) {
      activePorts.repository.loadActiveEntitiesByTypes = async (types) => {
        activeTargetedLoads += 1;
        activeTargetedTypes = types;
        return origActiveLoadByTypes(types);
      };
    }

    queries.length = 0;
    const tActiveStart = performance.now();
    await plugin.onScheduled?.({
      cron: '0 * * * *',
      scheduledTime: activePorts.clock.now().getTime(),
      siteConfig,
      mode: 'private',
      ports: activePorts,
    });
    const activeDurationMs = performance.now() - tActiveStart;
    const activeIncludedQueries = queries.filter((q) =>
      q.sql.includes('plugin_weekly_digest_included_batches')
    );
    expect(activeSnapshotLoads).toBe(0);
    expect(activeTargetedLoads).toBe(1);
    expect(activeTargetedTypes).toEqual(['person', 'event', 'place', 'source', 'media', 'narrative']);
    expect(activeIncludedQueries.length).toBe(1);
    expect(activeIncludedQueries[0]?.sql).toContain('WHERE batch_id IN (?)');
    expect(activeIncludedQueries[0]?.rowCount).toBe(0);
    expect(activeDurationMs).toBeGreaterThanOrEqual(0);
  });
});
