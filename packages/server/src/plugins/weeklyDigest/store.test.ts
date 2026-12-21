import { DatabaseSync } from 'node:sqlite';
import type {
  PluginDatabasePort,
  PluginSqlRunResult,
  PluginSqlStatement,
  PluginSqlValue,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { assertScopedPluginSql, splitPluginSqlStatements } from '../../http/pluginMigrations.js';
import { WEEKLY_DIGEST_DB_NAMESPACE, WEEKLY_DIGEST_PLUGIN_MIGRATIONS } from './migrations.js';
import {
  type DigestRunRow,
  InMemoryWeeklyDigestStore,
  SqlWeeklyDigestStore,
  type WeeklyDigestStore,
} from './store.js';

function createNodeSqliteDigestDb(): {
  readonly port: PluginDatabasePort;
  readonly close: () => void;
} {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  for (const migration of WEEKLY_DIGEST_PLUGIN_MIGRATIONS) {
    for (const stmt of splitPluginSqlStatements(migration.sql)) {
      db.exec(stmt);
    }
  }

  const port: PluginDatabasePort = {
    adapterKind: 'node-sqlite',
    namespace: WEEKLY_DIGEST_DB_NAMESPACE,
    async query<T>(
      sql: string,
      params: readonly PluginSqlValue[],
      parseRow: (raw: Record<string, unknown>) => T
    ): Promise<readonly T[]> {
      const scoped = assertScopedPluginSql(WEEKLY_DIGEST_DB_NAMESPACE, sql);
      const rows = db.prepare(scoped).all(...params) as Record<string, unknown>[];
      return rows.map((row) => parseRow(row));
    },
    async first<T>(
      sql: string,
      params: readonly PluginSqlValue[],
      parseRow: (raw: Record<string, unknown>) => T
    ): Promise<T | null> {
      const scoped = assertScopedPluginSql(WEEKLY_DIGEST_DB_NAMESPACE, sql);
      const row = db.prepare(scoped).get(...params) as Record<string, unknown> | undefined;
      return row ? parseRow(row) : null;
    },
    async run(sql: string, params: readonly PluginSqlValue[] = []): Promise<PluginSqlRunResult> {
      const scoped = assertScopedPluginSql(WEEKLY_DIGEST_DB_NAMESPACE, sql);
      const res = db.prepare(scoped).run(...params);
      return {
        changes: Number(res.changes),
        lastRowId: Number(res.lastInsertRowid),
      };
    },
    async batch(statements: readonly PluginSqlStatement[]): Promise<readonly PluginSqlRunResult[]> {
      const validated = statements.map((item) => ({
        sql: assertScopedPluginSql(WEEKLY_DIGEST_DB_NAMESPACE, item.sql),
        params: item.params ?? [],
      }));
      db.exec('BEGIN');
      try {
        const results: PluginSqlRunResult[] = [];
        for (const item of validated) {
          const res = db.prepare(item.sql).run(...item.params);
          results.push({
            changes: Number(res.changes),
            lastRowId: Number(res.lastInsertRowid),
          });
        }
        db.exec('COMMIT');
        return results;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  };

  return { port, close: () => db.close() };
}

function makeRun(overrides: Partial<DigestRunRow> = {}): DigestRunRow {
  return {
    run_id: 'run_2026_w49',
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
    frozen_digest_json: '{"subject":"Weekly Update"}',
    batch_count: 2,
    recipient_count: 2,
    sent_count: 0,
    failed_count: 0,
    excluded_summary_json: '{}',
    subject: 'Weekly Update',
    error_summary: null,
    started_at: '2026-12-06T14:00:00.000Z',
    completed_at: null,
    ...overrides,
  };
}

function runWeeklyDigestStoreContractSuite(
  label: string,
  factory: () => { readonly store: WeeklyDigestStore; readonly dispose?: () => void }
): void {
  describe(`WeeklyDigestStore contract: ${label}`, () => {
    it('manages subscriber opt-in, nonce bumps, display name preservation, suppression, and deletion', async () => {
      const { store, dispose } = factory();
      try {
        expect(await store.getSubscriber('alex@example.com')).toBeNull();
        expect(await store.listSubscribers()).toEqual([]);

        const created = await store.upsertSubscriber({
          email: '  Alex@Example.com ',
          subscribed: true,
          consent_source: 'onboarding',
          display_name: 'Alex Garcia',
          nowIso: '2026-12-01T10:00:00.000Z',
        });
        expect(created).toEqual({
          email: 'alex@example.com',
          subscribed: true,
          consent_source: 'onboarding',
          subscription_nonce: 1,
          display_name: 'Alex Garcia',
          subscribed_at: '2026-12-01T10:00:00.000Z',
          unsubscribed_at: null,
          suppressed_at: null,
          suppression_reason: null,
          updated_at: '2026-12-01T10:00:00.000Z',
        });

        const unsubscribed = await store.upsertSubscriber({
          email: 'alex@example.com',
          subscribed: false,
          consent_source: 'self_opt_in',
          bumpNonce: true,
          nowIso: '2026-12-02T10:00:00.000Z',
        });
        expect(unsubscribed.subscribed).toBe(false);
        expect(unsubscribed.consent_source).toBe('onboarding');
        expect(unsubscribed.display_name).toBe('Alex Garcia');
        expect(unsubscribed.subscription_nonce).toBe(2);
        expect(unsubscribed.subscribed_at).toBe('2026-12-01T10:00:00.000Z');
        expect(unsubscribed.unsubscribed_at).toBe('2026-12-02T10:00:00.000Z');

        const clearedName = await store.upsertSubscriber({
          email: 'alex@example.com',
          subscribed: true,
          consent_source: 'self_opt_in',
          display_name: null,
          nowIso: '2026-12-03T10:00:00.000Z',
        });
        expect(clearedName.display_name).toBeNull();
        expect(clearedName.subscription_nonce).toBe(2);
        expect(clearedName.unsubscribed_at).toBeNull();

        const optedOutNew = await store.upsertSubscriber({
          email: 'steward@example.org',
          subscribed: false,
          consent_source: 'self_opt_in',
          nowIso: '2026-12-03T11:00:00.000Z',
        });
        expect(optedOutNew.subscribed_at).toBeNull();
        expect(optedOutNew.unsubscribed_at).toBe('2026-12-03T11:00:00.000Z');

        await store.suppressSubscriber('alex@example.com', 'hard_bounce', '2026-12-04T09:00:00.000Z');
        const suppressedExisting = await store.getSubscriber('alex@example.com');
        expect(suppressedExisting?.subscribed).toBe(false);
        expect(suppressedExisting?.subscription_nonce).toBe(3);
        expect(suppressedExisting?.suppressed_at).toBe('2026-12-04T09:00:00.000Z');
        expect(suppressedExisting?.suppression_reason).toBe('hard_bounce');

        await store.suppressSubscriber('NEW@example.org', 'complaint', '2026-12-04T09:05:00.000Z');
        const suppressedNew = await store.getSubscriber('new@example.org');
        expect(suppressedNew?.subscription_nonce).toBe(2);
        expect(suppressedNew?.consent_source).toBe('self_opt_in');
        expect(suppressedNew?.suppression_reason).toBe('complaint');

        expect((await store.listSubscribers()).map((s) => s.email).toSorted()).toEqual([
          'alex@example.com',
          'new@example.org',
          'steward@example.org',
        ]);

        const runCreate = await store.createRunWithDeliveries({
          run: makeRun({ run_id: 'run_del_test', status: 'sent', completed_at: '2026-12-06T14:05:00.000Z' }),
          recipientEmails: ['alex@example.com', 'steward@example.org'],
        });
        expect(runCreate).toEqual({ created: true });

        await store.deleteSubscriber('ALEX@example.com');
        expect(await store.getSubscriber('alex@example.com')).toBeNull();
        expect((await store.listDeliveriesForRun('run_del_test')).map((d) => d.email)).toEqual([
          'steward@example.org',
        ]);
      } finally {
        dispose?.();
      }
    });

    it('enforces single-active-run and scheduled-week uniqueness, lease claims, and run progress updates', async () => {
      const { store, dispose } = factory();
      try {
        expect(await store.getActiveRun()).toBeNull();
        expect(await store.getRunById('missing')).toBeNull();
        expect(await store.hasScheduledRunForWeek('2026-W49')).toBe(false);
        expect(await store.getLatestTerminalScheduledRun()).toBeNull();

        const created = await store.createRunWithDeliveries({
          run: makeRun({ run_id: 'run_1', week_key: '2026-W49', status: 'partial' }),
          recipientEmails: ['alex@example.com', 'steward@example.org'],
        });
        expect(created).toEqual({ created: true });
        expect((await store.getActiveRun())?.run_id).toBe('run_1');
        expect(await store.hasScheduledRunForWeek('2026-W49')).toBe(true);

        const activeConflict = await store.createRunWithDeliveries({
          run: makeRun({ run_id: 'run_2', week_key: '2026-W50', status: 'running' }),
          recipientEmails: ['alex@example.com'],
        });
        expect(activeConflict).toEqual({ created: false, reason: 'ACTIVE_RUN_EXISTS' });

        expect(
          await store.acquireOrReclaimRunLease({
            runId: 'missing',
            leaseOwner: 'worker-a',
            leaseExpiresAt: '2026-12-06T14:05:00.000Z',
            nowIso: '2026-12-06T14:00:00.000Z',
          })
        ).toBe(false);

        expect(
          await store.acquireOrReclaimRunLease({
            runId: 'run_1',
            leaseOwner: 'worker-a',
            leaseExpiresAt: '2026-12-06T14:05:00.000Z',
            nowIso: '2026-12-06T14:00:00.000Z',
          })
        ).toBe(true);

        // Lease still valid -> second worker cannot acquire
        expect(
          await store.acquireOrReclaimRunLease({
            runId: 'run_1',
            leaseOwner: 'worker-b',
            leaseExpiresAt: '2026-12-06T14:08:00.000Z',
            nowIso: '2026-12-06T14:03:00.000Z',
          })
        ).toBe(false);

        // Lease expired -> second worker reclaims and increments tick_count
        expect(
          await store.acquireOrReclaimRunLease({
            runId: 'run_1',
            leaseOwner: 'worker-b',
            leaseExpiresAt: '2026-12-06T14:11:00.000Z',
            nowIso: '2026-12-06T14:06:00.000Z',
          })
        ).toBe(true);
        const reclaimed = await store.getRunById('run_1');
        expect(reclaimed?.lease_owner).toBe('worker-b');
        expect(reclaimed?.tick_count).toBe(2);

        // Update without clearing frozen snapshot
        await store.updateRunProgress({
          runId: 'run_1',
          status: 'partial',
          sentCount: 1,
          failedCount: 0,
          errorSummary: null,
          completedAt: null,
          clearFrozenSnapshot: false,
          nowIso: '2026-12-06T14:07:00.000Z',
        });
        expect((await store.getRunById('run_1'))?.frozen_digest_json).toBe('{"subject":"Weekly Update"}');

        // Finalize run and clear frozen snapshot
        await store.updateRunProgress({
          runId: 'run_1',
          status: 'sent',
          sentCount: 2,
          failedCount: 0,
          errorSummary: null,
          completedAt: '2026-12-06T14:08:00.000Z',
          clearFrozenSnapshot: true,
          nowIso: '2026-12-06T14:08:00.000Z',
        });
        const finished = await store.getRunById('run_1');
        expect(finished?.status).toBe('sent');
        expect(finished?.frozen_digest_json).toBeNull();
        expect(await store.getActiveRun()).toBeNull();

        // Missing run update is a safe no-op
        await store.updateRunProgress({
          runId: 'does_not_exist',
          status: 'failed',
          sentCount: 0,
          failedCount: 0,
          errorSummary: 'none',
          completedAt: '2026-12-06T14:09:00.000Z',
          nowIso: '2026-12-06T14:09:00.000Z',
        });

        // Scheduled duplicate week is rejected even when no run is active
        const weekConflict = await store.createRunWithDeliveries({
          run: makeRun({
            run_id: 'run_dup_week',
            week_key: '2026-W49',
            trigger_kind: 'scheduled',
            status: 'skipped_empty',
            completed_at: '2026-12-06T14:10:00.000Z',
          }),
          recipientEmails: [],
        });
        expect(weekConflict).toEqual({ created: false, reason: 'WEEK_ALREADY_SENT' });

        // Manual run for the same week succeeds and is excluded from getLatestTerminalScheduledRun
        const manualRes = await store.createRunWithDeliveries({
          run: makeRun({
            run_id: 'run_manual_1',
            week_key: '2026-W49',
            trigger_kind: 'manual',
            status: 'sent',
            window_end: '2026-12-07T14:00:00.000Z',
            started_at: '2026-12-07T14:00:00.000Z',
            completed_at: '2026-12-07T14:01:00.000Z',
          }),
          recipientEmails: ['alex@example.com'],
        });
        expect(manualRes).toEqual({ created: true });

        expect((await store.getLatestTerminalScheduledRun())?.run_id).toBe('run_1');
        expect((await store.listRecentRuns(1)).map((r) => r.run_id)).toEqual(['run_manual_1']);
        expect((await store.listRecentRuns(5)).map((r) => r.run_id)).toEqual(['run_manual_1', 'run_1']);
      } finally {
        dispose?.();
      }
    });

    it('claims chunks, reconciles stale sending rows, tracks sent/failed states, batches, cron state, and purges old deliveries', async () => {
      const { store, dispose } = factory();
      try {
        expect(await store.listDeliveriesForRun('missing')).toEqual([]);
        expect(
          await store.claimDeliveriesForChunk({
            runId: 'missing',
            leaseOwner: 'w1',
            chunkIndex: 0,
            limit: 10,
            nowIso: '2026-12-06T14:00:00.000Z',
          })
        ).toEqual([]);
        expect(
          await store.reconcileStaleSendingDeliveries({
            runId: 'missing',
            currentLeaseOwner: 'w1',
            staleBeforeIso: '2026-12-06T13:55:00.000Z',
            mode: 'reset_transient',
            nowIso: '2026-12-06T14:00:00.000Z',
          })
        ).toBe(0);

        await store.createRunWithDeliveries({
          run: makeRun({ run_id: 'run_chunk', status: 'running', lease_owner: 'w1' }),
          recipientEmails: ['a@example.com', 'b@example.com', 'c@example.com'],
        });

        // Claim first 2 of 3
        const firstClaim = await store.claimDeliveriesForChunk({
          runId: 'run_chunk',
          leaseOwner: 'w1',
          chunkIndex: 0,
          limit: 2,
          nowIso: '2026-12-06T14:00:00.000Z',
        });
        expect(firstClaim.map((d) => d.email)).toEqual(['a@example.com', 'b@example.com']);
        expect(firstClaim[0]?.attempt_count).toBe(1);
        expect(firstClaim[0]?.chunk_index).toBe(0);

        // Fresh own-lease rows are NOT reconciled
        expect(
          await store.reconcileStaleSendingDeliveries({
            runId: 'run_chunk',
            currentLeaseOwner: 'w1',
            staleBeforeIso: '2026-12-06T13:55:00.000Z',
            mode: 'reset_transient',
            nowIso: '2026-12-06T14:01:00.000Z',
          })
        ).toBe(0);

        // Mark a@ sent, leave b@ in 'sending' for stale reconciliation
        await store.markDeliverySent({
          runId: 'run_chunk',
          email: 'A@example.com',
          messageId: 'msg_1',
          nowIso: '2026-12-06T14:01:00.000Z',
        });
        // Missing run/email no-ops
        await store.markDeliverySent({
          runId: 'missing',
          email: 'a@example.com',
          messageId: null,
          nowIso: '2026-12-06T14:01:00.000Z',
        });
        await store.markDeliveryFailed({
          runId: 'missing',
          email: 'a@example.com',
          permanent: true,
          errorCode: 'ERR',
          errorMessage: 'none',
          nextRetryAt: null,
        });

        // Another worker reconciles stale sending row b@ in reset_transient mode
        const resetCount = await store.reconcileStaleSendingDeliveries({
          runId: 'run_chunk',
          currentLeaseOwner: 'w2',
          staleBeforeIso: '2026-12-06T14:02:00.000Z',
          mode: 'reset_transient',
          nowIso: '2026-12-06T14:06:00.000Z',
        });
        expect(resetCount).toBe(1);

        // Claim b@ (retrying transient, preserving chunk_index 0) and c@ (pending, chunk_index 1)
        const secondClaim = await store.claimDeliveriesForChunk({
          runId: 'run_chunk',
          leaseOwner: 'w2',
          chunkIndex: 1,
          limit: 5,
          nowIso: '2026-12-06T14:06:00.000Z',
        });
        const bClaim = secondClaim.find((d) => d.email === 'b@example.com');
        const cClaim = secondClaim.find((d) => d.email === 'c@example.com');
        expect(bClaim?.attempt_count).toBe(2);
        expect(bClaim?.chunk_index).toBe(0);
        expect(cClaim?.attempt_count).toBe(1);
        expect(cClaim?.chunk_index).toBe(1);

        // Mark b@ transiently failed for the future, so it is not eligible immediately
        await store.markDeliveryFailed({
          runId: 'run_chunk',
          email: 'b@example.com',
          permanent: false,
          errorCode: 'RATE_LIMIT',
          errorMessage: '429',
          nextRetryAt: '2026-12-06T15:00:00.000Z',
        });
        expect(
          await store.claimDeliveriesForChunk({
            runId: 'run_chunk',
            leaseOwner: 'w2',
            chunkIndex: 2,
            limit: 5,
            nowIso: '2026-12-06T14:10:00.000Z',
          })
        ).toEqual([]);

        // Fail stale sending c@ permanently in fail_permanent mode
        const permCount = await store.reconcileStaleSendingDeliveries({
          runId: 'run_chunk',
          currentLeaseOwner: 'w3',
          staleBeforeIso: '2026-12-06T14:12:00.000Z',
          mode: 'fail_permanent',
          nowIso: '2026-12-06T14:15:00.000Z',
        });
        expect(permCount).toBe(1);

        // Mark b@ permanently failed explicitly
        await store.markDeliveryFailed({
          runId: 'run_chunk',
          email: 'b@example.com',
          permanent: true,
          errorCode: 'BOUNCE',
          errorMessage: 'hard bounce',
          nextRetryAt: '2026-12-06T16:00:00.000Z',
        });
        const deliveries = await store.listDeliveriesForRun('run_chunk');
        const bFinal = deliveries.find((d) => d.email === 'b@example.com');
        const cFinal = deliveries.find((d) => d.email === 'c@example.com');
        expect(bFinal?.status).toBe('failed_permanent');
        expect(bFinal?.next_retry_at).toBeNull();
        expect(cFinal?.status).toBe('failed_permanent');
        expect(cFinal?.error_code).toBe('CRASH_AFTER_DISPATCH');

        // Included batch IDs (empty no-op + idempotent insert + filtered lookup)
        expect([...(await store.listIncludedBatchIds())]).toEqual([]);
        expect([...(await store.listIncludedBatchIds([]))]).toEqual([]);
        await store.recordIncludedBatches('run_chunk', [], '2026-12-06T14:15:00.000Z');
        await store.recordIncludedBatches('run_chunk', ['batch_1', 'batch_2'], '2026-12-06T14:15:00.000Z');
        await store.recordIncludedBatches('run_chunk', ['batch_1'], '2026-12-06T14:16:00.000Z');
        expect([...(await store.listIncludedBatchIds())].toSorted()).toEqual(['batch_1', 'batch_2']);
        expect([...(await store.listIncludedBatchIds([]))]).toEqual([]);
        expect([...(await store.listIncludedBatchIds(['batch_1', 'batch_missing']))]).toEqual(['batch_1']);

        // Cron state insert + update
        expect(await store.getCronState()).toBeNull();
        await store.upsertCronState({
          last_tick_at: '2026-12-06T14:00:00.000Z',
          last_cron_expr: '0 * * * *',
          observed_interval_minutes: 60,
          last_outcome: 'idle',
          last_skip_reason: 'NOT_DUE',
          next_scheduled_send_utc: '2026-12-13T14:00:00.000Z',
          updated_at: '2026-12-06T14:00:00.000Z',
        });
        const cron1 = await store.getCronState();
        expect(cron1?.observed_interval_minutes).toBe(60);
        expect(cron1?.last_skip_reason).toBe('NOT_DUE');

        await store.upsertCronState({
          last_tick_at: null,
          last_cron_expr: null,
          observed_interval_minutes: null,
          last_outcome: null,
          last_skip_reason: null,
          next_scheduled_send_utc: null,
          updated_at: '2026-12-06T15:00:00.000Z',
        });
        const cron2 = await store.getCronState();
        expect(cron2).toEqual({
          last_tick_at: null,
          last_cron_expr: null,
          observed_interval_minutes: null,
          last_outcome: null,
          last_skip_reason: null,
          next_scheduled_send_utc: null,
          updated_at: '2026-12-06T15:00:00.000Z',
        });

        // Purge old completed deliveries only
        await store.updateRunProgress({
          runId: 'run_chunk',
          status: 'partial_complete',
          sentCount: 1,
          failedCount: 2,
          errorSummary: '2 failed',
          completedAt: '2026-10-01T00:00:00.000Z',
          clearFrozenSnapshot: true,
          nowIso: '2026-10-01T00:00:00.000Z',
        });
        const purged = await store.purgeOldDeliveries('2026-11-01T00:00:00.000Z');
        expect(purged).toBe(3);
        expect(await store.listDeliveriesForRun('run_chunk')).toEqual([]);
      } finally {
        dispose?.();
      }
    });

    it('loads subscriber delivery metadata in chunks of <= 80, records mixed chunk outcomes atomically, and aggregates delivery status counts', async () => {
      const { store, dispose } = factory();
      try {
        expect(await store.getSubscriberDeliveryMeta([])).toEqual(new Map());

        // Seed 95 subscribers (> 80 to exercise IN-clause chunking)
        const seededEmails: string[] = [];
        for (let i = 0; i < 95; i += 1) {
          const email = `member-${String(i).padStart(3, '0')}@example.com`;
          seededEmails.push(email);
          await store.upsertSubscriber({
            email,
            subscribed: true,
            consent_source: i === 0 ? 'onboarding' : 'self_opt_in',
            display_name: i === 0 ? 'Member Zero' : null,
            nowIso: '2026-12-01T10:00:00.000Z',
          });
        }
        // Bump nonce for member-000 to 2 and member-094 to 3
        await store.upsertSubscriber({
          email: 'member-000@example.com',
          subscribed: true,
          consent_source: 'self_opt_in',
          bumpNonce: true,
          nowIso: '2026-12-02T10:00:00.000Z',
        });
        await store.upsertSubscriber({
          email: 'member-094@example.com',
          subscribed: true,
          consent_source: 'self_opt_in',
          bumpNonce: true,
          nowIso: '2026-12-02T10:00:00.000Z',
        });
        await store.upsertSubscriber({
          email: 'member-094@example.com',
          subscribed: true,
          consent_source: 'self_opt_in',
          bumpNonce: true,
          nowIso: '2026-12-03T10:00:00.000Z',
        });

        const meta = await store.getSubscriberDeliveryMeta([
          '  MEMBER-000@Example.com ',
          ...seededEmails,
          'missing@example.org',
          'member-094@example.com',
        ]);
        expect(meta.size).toBe(95);
        expect(meta.get('member-000@example.com')).toEqual({
          subscription_nonce: 2,
          display_name: 'Member Zero',
        });
        expect(meta.get('member-050@example.com')).toEqual({
          subscription_nonce: 1,
          display_name: null,
        });
        expect(meta.get('member-094@example.com')).toEqual({
          subscription_nonce: 3,
          display_name: null,
        });
        expect(meta.has('missing@example.org')).toBe(false);

        // Delivery status counts on missing run
        expect(await store.getDeliveryStatusCounts('missing_run')).toEqual({
          pending: 0,
          sending: 0,
          sent: 0,
          failed_transient: 0,
          failed_permanent: 0,
        });

        await store.createRunWithDeliveries({
          run: makeRun({ run_id: 'run_outcomes', recipient_count: 5 }),
          recipientEmails: [
            'member-000@example.com',
            'member-001@example.com',
            'member-002@example.com',
            'member-003@example.com',
            'member-004@example.com',
          ],
        });

        // Empty recordChunkOutcomes is a no-op
        await store.recordChunkOutcomes({
          runId: 'run_outcomes',
          sent: [],
          failed: [],
          suppressions: [],
        });

        // Claim 4 of 5 so 1 remains pending and 1 stays sending after recording 3 outcomes
        const claimed = await store.claimDeliveriesForChunk({
          runId: 'run_outcomes',
          leaseOwner: 'worker-1',
          chunkIndex: 0,
          limit: 4,
          nowIso: '2026-12-06T14:00:00.000Z',
        });
        expect(claimed.length).toBe(4);

        await store.recordChunkOutcomes({
          runId: 'run_outcomes',
          sent: [
            {
              email: 'MEMBER-001@example.com',
              messageId: 're_msg_1',
              nowIso: '2026-12-06T14:01:00.000Z',
            },
          ],
          failed: [
            {
              email: 'member-002@example.com',
              permanent: false,
              errorCode: 'RATE_LIMIT',
              errorMessage: '429 retry later',
              nextRetryAt: '2026-12-06T14:16:00.000Z',
            },
            {
              email: 'member-000@example.com',
              permanent: true,
              errorCode: 'BOUNCE',
              errorMessage: 'hard bounce',
              nextRetryAt: '2026-12-06T15:00:00.000Z',
            },
          ],
          suppressions: [
            {
              email: 'member-000@example.com',
              reason: 'provider_suppressed',
              nowIso: '2026-12-06T14:01:00.000Z',
            },
            {
              email: 'NEW-BOUNCE@example.org',
              reason: 'provider_suppressed',
              nowIso: '2026-12-06T14:01:00.000Z',
            },
          ],
        });

        expect(await store.getDeliveryStatusCounts('run_outcomes')).toEqual({
          pending: 1,
          sending: 1,
          sent: 1,
          failed_transient: 1,
          failed_permanent: 1,
        });

        const deliveries = await store.listDeliveriesForRun('run_outcomes');
        const sentRow = deliveries.find((d) => d.email === 'member-001@example.com');
        const transientRow = deliveries.find((d) => d.email === 'member-002@example.com');
        const permRow = deliveries.find((d) => d.email === 'member-000@example.com');
        expect(sentRow?.status).toBe('sent');
        expect(sentRow?.provider_message_id).toBe('re_msg_1');
        expect(transientRow?.status).toBe('failed_transient');
        expect(transientRow?.next_retry_at).toBe('2026-12-06T14:16:00.000Z');
        expect(permRow?.status).toBe('failed_permanent');
        expect(permRow?.next_retry_at).toBeNull();

        const suppressedExisting = await store.getSubscriber('member-000@example.com');
        expect(suppressedExisting?.subscribed).toBe(false);
        expect(suppressedExisting?.subscription_nonce).toBe(3);
        expect(suppressedExisting?.consent_source).toBe('onboarding');
        expect(suppressedExisting?.display_name).toBe('Member Zero');
        expect(suppressedExisting?.suppression_reason).toBe('provider_suppressed');

        const suppressedNew = await store.getSubscriber('new-bounce@example.org');
        expect(suppressedNew?.subscribed).toBe(false);
        expect(suppressedNew?.subscription_nonce).toBe(2);
        expect(suppressedNew?.consent_source).toBe('self_opt_in');
        expect(suppressedNew?.suppression_reason).toBe('provider_suppressed');
      } finally {
        dispose?.();
      }
    });
  });
}

runWeeklyDigestStoreContractSuite('InMemoryWeeklyDigestStore', () => ({
  store: new InMemoryWeeklyDigestStore(),
}));

runWeeklyDigestStoreContractSuite('SqlWeeklyDigestStore (node:sqlite)', () => {
  const { port, close } = createNodeSqliteDigestDb();
  return { store: new SqlWeeklyDigestStore(port), dispose: close };
});

describe('SqlWeeklyDigestStore defensive error and sparse-row mapping', () => {
  it('rethrows unexpected batch errors and handles sparse SQL rows with default values', async () => {
    const failingPort: PluginDatabasePort = {
      adapterKind: 'stub',
      namespace: WEEKLY_DIGEST_DB_NAMESPACE,
      async query<T>(
        _sql: string,
        _params: readonly PluginSqlValue[],
        parseRow: (raw: Record<string, unknown>) => T
      ): Promise<readonly T[]> {
        return [parseRow({})];
      },
      async first<T>(
        _sql: string,
        _params: readonly PluginSqlValue[],
        parseRow: (raw: Record<string, unknown>) => T
      ): Promise<T | null> {
        return parseRow({});
      },
      async run(): Promise<PluginSqlRunResult> {
        return { changes: undefined as unknown as number };
      },
      async batch(): Promise<readonly PluginSqlRunResult[]> {
        throw new Error('D1 transient storage error');
      },
    };
    const store = new SqlWeeklyDigestStore(failingPort);

    await expect(
      store.createRunWithDeliveries({ run: makeRun(), recipientEmails: ['alex@example.com'] })
    ).rejects.toThrow('D1 transient storage error');

    const nonErrorPort: PluginDatabasePort = {
      ...failingPort,
      async batch(): Promise<readonly PluginSqlRunResult[]> {
        throw 'non-error failure';
      },
    };
    await expect(
      new SqlWeeklyDigestStore(nonErrorPort).createRunWithDeliveries({ run: makeRun(), recipientEmails: [] })
    ).rejects.toBe('non-error failure');

    // Sparse row defaults for subscriber, run, delivery, batch ids, cron state, and omitted changes
    const sub = await store.getSubscriber('alex@example.com');
    expect(sub).toEqual({
      email: '',
      subscribed: false,
      consent_source: 'self_opt_in',
      subscription_nonce: 1,
      display_name: null,
      subscribed_at: null,
      unsubscribed_at: null,
      suppressed_at: null,
      suppression_reason: null,
      updated_at: '',
    });

    const run = await store.getRunById('r');
    expect(run?.trigger_kind).toBe('scheduled');
    expect(run?.status).toBe('failed');
    expect(run?.tick_count).toBe(0);
    expect(run?.batch_count).toBe(0);

    const deliveries = await store.listDeliveriesForRun('r');
    expect(deliveries[0]).toEqual({
      run_id: '',
      email: '',
      status: 'pending',
      claimed_by: null,
      claimed_at: null,
      chunk_index: null,
      attempt_count: 0,
      next_retry_at: null,
      provider_message_id: null,
      sent_at: null,
      error_code: null,
      error_message: null,
    });

    expect(await store.hasScheduledRunForWeek('2026-W49')).toBe(false);
    expect([...(await store.listIncludedBatchIds())]).toEqual(['']);
    expect((await store.getCronState())?.updated_at).toBe('');
    expect(
      await store.acquireOrReclaimRunLease({
        runId: 'r',
        leaseOwner: 'w',
        leaseExpiresAt: '2026-12-06T14:05:00.000Z',
        nowIso: '2026-12-06T14:00:00.000Z',
      })
    ).toBe(false);
    expect(
      await store.reconcileStaleSendingDeliveries({
        runId: 'r',
        currentLeaseOwner: 'w',
        staleBeforeIso: '2026-12-06T13:55:00.000Z',
        mode: 'reset_transient',
        nowIso: '2026-12-06T14:00:00.000Z',
      })
    ).toBe(0);
    expect(
      await store.reconcileStaleSendingDeliveries({
        runId: 'r',
        currentLeaseOwner: 'w',
        staleBeforeIso: '2026-12-06T13:55:00.000Z',
        mode: 'fail_permanent',
        nowIso: '2026-12-06T14:00:00.000Z',
      })
    ).toBe(0);
    expect(await store.purgeOldDeliveries('2026-12-06T14:00:00.000Z')).toBe(0);
    expect(await store.getSubscriberDeliveryMeta(['alex@example.com'])).toEqual(new Map());
    expect(await store.getDeliveryStatusCounts('r')).toEqual({
      pending: 0,
      sending: 0,
      sent: 0,
      failed_transient: 0,
      failed_permanent: 0,
    });

    const sparseBatchPort: PluginDatabasePort = {
      ...failingPort,
      async batch(statements: readonly PluginSqlStatement[]): Promise<readonly PluginSqlRunResult[]> {
        return statements.map(() => ({ changes: undefined as unknown as number }));
      },
    };
    expect(
      await new SqlWeeklyDigestStore(sparseBatchPort).claimDeliveriesForChunk({
        runId: 'r',
        leaseOwner: 'w',
        chunkIndex: 0,
        limit: 5,
        nowIso: '2026-12-06T14:00:00.000Z',
      })
    ).toEqual([]);
  });

  it('omits contended rows during batched CAS claimDeliveriesForChunk and chunks batches > 100 statements', async () => {
    const { port, close } = createNodeSqliteDigestDb();
    try {
      const store = new SqlWeeklyDigestStore(port);
      await store.createRunWithDeliveries({
        run: makeRun({ run_id: 'run_cas', recipient_count: 4 }),
        recipientEmails: ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com'],
      });

      // Simulate a concurrent worker claiming b@ and d@ between candidate SELECT and batched CAS UPDATE
      let injectedContention = false;
      const contendedPort: PluginDatabasePort = {
        ...port,
        async batch(statements: readonly PluginSqlStatement[]): Promise<readonly PluginSqlRunResult[]> {
          if (!injectedContention) {
            injectedContention = true;
            await port.run(
              `UPDATE plugin_weekly_digest_deliveries
               SET status = 'sending', claimed_by = 'other-worker', claimed_at = '2026-12-06T14:00:00.000Z', attempt_count = 1
               WHERE run_id = 'run_cas' AND email IN ('b@example.com', 'd@example.com')`
            );
          }
          return port.batch(statements);
        },
      };

      const contendedStore = new SqlWeeklyDigestStore(contendedPort);
      const claimed = await contendedStore.claimDeliveriesForChunk({
        runId: 'run_cas',
        leaseOwner: 'worker-1',
        chunkIndex: 2,
        limit: 4,
        nowIso: '2026-12-06T14:00:01.000Z',
      });
      expect(claimed.map((row) => row.email)).toEqual(['a@example.com', 'c@example.com']);
      expect(claimed.every((row) => row.attempt_count === 1 && row.chunk_index === 2)).toBe(true);

      // Verify executeBatchedStatements chunks > 100 statements into <= 100 per db.batch call
      const batchSizes: number[] = [];
      const trackingPort: PluginDatabasePort = {
        ...port,
        async batch(statements: readonly PluginSqlStatement[]): Promise<readonly PluginSqlRunResult[]> {
          batchSizes.push(statements.length);
          return port.batch(statements);
        },
      };
      const trackingStore = new SqlWeeklyDigestStore(trackingPort);
      await trackingStore.recordChunkOutcomes({
        runId: 'run_cas',
        sent: Array.from({ length: 105 }, (_, i) => ({
          email: `bulk-${i}@example.com`,
          messageId: `msg_${i}`,
          nowIso: '2026-12-06T14:05:00.000Z',
        })),
        failed: [],
        suppressions: [],
      });
      expect(batchSizes).toEqual([100, 5]);
    } finally {
      close();
    }
  });

  it('filters listIncludedBatchIds with parameterized WHERE IN chunks and runs zero queries for empty arrays', async () => {
    const { port, close } = createNodeSqliteDigestDb();
    try {
      const store = new SqlWeeklyDigestStore(port);
      await store.createRunWithDeliveries({
        run: makeRun({ run_id: 'run_batches', recipient_count: 1 }),
        recipientEmails: ['a@example.com'],
      });

      const seededBatchIds = Array.from({ length: 175 }, (_, i) => `batch_${String(i).padStart(3, '0')}`);
      for (let offset = 0; offset < seededBatchIds.length; offset += 50) {
        await store.recordIncludedBatches(
          'run_batches',
          seededBatchIds.slice(offset, offset + 50),
          '2026-12-06T14:15:00.000Z'
        );
      }

      const recordedQueries: Array<{ sql: string; params: readonly PluginSqlValue[] }> = [];
      const trackingPort: PluginDatabasePort = {
        ...port,
        async query<T>(
          sql: string,
          params: readonly PluginSqlValue[],
          parseRow: (raw: Record<string, unknown>) => T
        ): Promise<readonly T[]> {
          recordedQueries.push({ sql, params });
          return port.query(sql, params, parseRow);
        },
      };
      const trackingStore = new SqlWeeklyDigestStore(trackingPort);

      // 1. Empty array runs zero SQL queries
      expect([...(await trackingStore.listIncludedBatchIds([]))]).toEqual([]);
      expect(recordedQueries).toHaveLength(0);

      // 2. Small batch list runs 1 parameterized WHERE batch_id IN (?, ?) query
      const smallMatch = await trackingStore.listIncludedBatchIds(['batch_005', 'batch_not_present']);
      expect([...smallMatch]).toEqual(['batch_005']);
      expect(recordedQueries).toHaveLength(1);
      expect(recordedQueries[0]?.sql).toContain(
        'FROM plugin_weekly_digest_included_batches WHERE batch_id IN (?, ?)'
      );
      expect(recordedQueries[0]?.params).toEqual(['batch_005', 'batch_not_present']);

      // 3. Large input (> 80 bind limit) deduplicates and chunks into <= 80 params per query
      recordedQueries.length = 0;
      const largeLookup = [
        ...seededBatchIds,
        'batch_000',
        'batch_001',
        'batch_missing_1',
        'batch_missing_2',
        'batch_missing_3',
      ];
      const largeMatch = await trackingStore.listIncludedBatchIds(largeLookup);
      expect(largeMatch.size).toBe(175);
      expect(largeMatch.has('batch_000')).toBe(true);
      expect(largeMatch.has('batch_174')).toBe(true);
      expect(largeMatch.has('batch_missing_1')).toBe(false);
      // 178 unique IDs -> ceil(178 / 80) = 3 chunks: [80, 80, 18]
      expect(recordedQueries.map((q) => q.params.length)).toEqual([80, 80, 18]);
      for (const q of recordedQueries) {
        expect(q.sql).toContain('WHERE batch_id IN (');
      }

      // 4. Zero-argument signature still returns all recorded batch IDs
      recordedQueries.length = 0;
      const allBatches = await trackingStore.listIncludedBatchIds();
      expect(allBatches.size).toBe(175);
      expect(recordedQueries).toHaveLength(1);
      expect(recordedQueries[0]?.sql).toBe('SELECT batch_id FROM plugin_weekly_digest_included_batches');
    } finally {
      close();
    }
  });
});
