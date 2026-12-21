import type { PluginDatabasePort, PluginSqlRunResult, PluginSqlStatement } from '@kinloom/core';

export type DigestConsentSource = 'self_opt_in' | 'onboarding';
export type DigestSuppressionReason = 'hard_bounce' | 'complaint' | 'provider_suppressed';
export type DigestTriggerKind = 'scheduled' | 'manual' | 'manual_force';
export type DigestRunStatus =
  | 'running'
  | 'sent'
  | 'partial'
  | 'partial_complete'
  | 'skipped_empty'
  | 'failed';
export type DigestDeliveryStatus = 'pending' | 'sending' | 'sent' | 'failed_transient' | 'failed_permanent';

export interface DigestSubscriberRow {
  readonly email: string;
  readonly subscribed: boolean;
  readonly consent_source: DigestConsentSource;
  readonly subscription_nonce: number;
  readonly display_name: string | null;
  readonly subscribed_at: string | null;
  readonly unsubscribed_at: string | null;
  readonly suppressed_at: string | null;
  readonly suppression_reason: DigestSuppressionReason | null;
  readonly updated_at: string;
}

export interface DigestRunRow {
  readonly run_id: string;
  readonly week_key: string;
  readonly trigger_kind: DigestTriggerKind;
  readonly triggered_by: string | null;
  readonly window_start: string;
  readonly window_end: string;
  readonly status: DigestRunStatus;
  readonly lease_owner: string | null;
  readonly lease_expires_at: string | null;
  readonly last_heartbeat_at: string | null;
  readonly tick_count: number;
  readonly frozen_digest_json: string | null;
  readonly batch_count: number;
  readonly recipient_count: number;
  readonly sent_count: number;
  readonly failed_count: number;
  readonly excluded_summary_json: string | null;
  readonly subject: string;
  readonly error_summary: string | null;
  readonly started_at: string;
  readonly completed_at: string | null;
}

export interface DigestDeliveryRow {
  readonly run_id: string;
  readonly email: string;
  readonly status: DigestDeliveryStatus;
  readonly claimed_by: string | null;
  readonly claimed_at: string | null;
  readonly chunk_index: number | null;
  readonly attempt_count: number;
  readonly next_retry_at: string | null;
  readonly provider_message_id: string | null;
  readonly sent_at: string | null;
  readonly error_code: string | null;
  readonly error_message: string | null;
}

export interface DigestCronStateRow {
  readonly last_tick_at: string | null;
  readonly last_cron_expr: string | null;
  readonly observed_interval_minutes: number | null;
  readonly last_outcome: string | null;
  readonly last_skip_reason: string | null;
  readonly next_scheduled_send_utc: string | null;
  readonly updated_at: string;
}

export interface CreateRunWithDeliveriesInput {
  readonly run: DigestRunRow;
  readonly recipientEmails: readonly string[];
}

export interface SubscriberDeliveryMeta {
  readonly subscription_nonce: number;
  readonly display_name: string | null;
}

export interface DeliveryStatusCounts {
  readonly pending: number;
  readonly sending: number;
  readonly sent: number;
  readonly failed_transient: number;
  readonly failed_permanent: number;
}

export interface DeliverySentOutcome {
  readonly email: string;
  readonly messageId: string | null;
  readonly nowIso: string;
}

export interface DeliveryFailedOutcome {
  readonly email: string;
  readonly permanent: boolean;
  readonly errorCode: string;
  readonly errorMessage: string;
  readonly nextRetryAt: string | null;
}

export interface SubscriberSuppressionOutcome {
  readonly email: string;
  readonly reason: DigestSuppressionReason;
  readonly nowIso: string;
}

export interface RecordChunkOutcomesInput {
  readonly runId: string;
  readonly sent: readonly DeliverySentOutcome[];
  readonly failed: readonly DeliveryFailedOutcome[];
  readonly suppressions: readonly SubscriberSuppressionOutcome[];
}

export interface WeeklyDigestStore {
  getSubscriber(email: string): Promise<DigestSubscriberRow | null>;
  getSubscriberDeliveryMeta(emails: readonly string[]): Promise<ReadonlyMap<string, SubscriberDeliveryMeta>>;
  listSubscribers(): Promise<readonly DigestSubscriberRow[]>;
  upsertSubscriber(input: {
    readonly email: string;
    readonly subscribed: boolean;
    readonly consent_source: DigestConsentSource;
    readonly display_name?: string | null;
    readonly bumpNonce?: boolean;
    readonly nowIso: string;
  }): Promise<DigestSubscriberRow>;
  suppressSubscriber(email: string, reason: DigestSuppressionReason, nowIso: string): Promise<void>;
  deleteSubscriber(email: string): Promise<void>;

  getActiveRun(): Promise<DigestRunRow | null>;
  getRunById(runId: string): Promise<DigestRunRow | null>;
  listRecentRuns(limit: number): Promise<readonly DigestRunRow[]>;
  hasScheduledRunForWeek(weekKey: string): Promise<boolean>;
  getLatestTerminalScheduledRun(): Promise<DigestRunRow | null>;
  createRunWithDeliveries(
    input: CreateRunWithDeliveriesInput
  ): Promise<
    | { readonly created: true }
    | { readonly created: false; readonly reason: 'ACTIVE_RUN_EXISTS' | 'WEEK_ALREADY_SENT' }
  >;
  acquireOrReclaimRunLease(params: {
    readonly runId: string;
    readonly leaseOwner: string;
    readonly leaseExpiresAt: string;
    readonly nowIso: string;
  }): Promise<boolean>;
  updateRunProgress(params: {
    readonly runId: string;
    readonly status: DigestRunStatus;
    readonly sentCount: number;
    readonly failedCount: number;
    readonly errorSummary: string | null;
    readonly completedAt: string | null;
    readonly clearFrozenSnapshot?: boolean;
    readonly nowIso: string;
  }): Promise<void>;

  listDeliveriesForRun(runId: string): Promise<readonly DigestDeliveryRow[]>;
  getDeliveryStatusCounts(runId: string): Promise<DeliveryStatusCounts>;
  reconcileStaleSendingDeliveries(params: {
    readonly runId: string;
    readonly currentLeaseOwner: string;
    readonly staleBeforeIso: string;
    readonly mode: 'reset_transient' | 'fail_permanent';
    readonly nowIso: string;
  }): Promise<number>;
  claimDeliveriesForChunk(params: {
    readonly runId: string;
    readonly leaseOwner: string;
    readonly chunkIndex: number;
    readonly limit: number;
    readonly nowIso: string;
  }): Promise<readonly DigestDeliveryRow[]>;
  markDeliverySent(params: {
    readonly runId: string;
    readonly email: string;
    readonly messageId: string | null;
    readonly nowIso: string;
  }): Promise<void>;
  markDeliveryFailed(params: {
    readonly runId: string;
    readonly email: string;
    readonly permanent: boolean;
    readonly errorCode: string;
    readonly errorMessage: string;
    readonly nextRetryAt: string | null;
  }): Promise<void>;
  recordChunkOutcomes(input: RecordChunkOutcomesInput): Promise<void>;

  listIncludedBatchIds(batchIds?: readonly string[]): Promise<ReadonlySet<string>>;
  recordIncludedBatches(runId: string, batchIds: readonly string[], nowIso: string): Promise<void>;

  getCronState(): Promise<DigestCronStateRow | null>;
  upsertCronState(state: DigestCronStateRow): Promise<void>;
  purgeOldDeliveries(olderThanIso: string): Promise<number>;
}

/**
 * In-memory implementation backing `@kinloom/server` unit tests and 24-case Hegel
 * delivery/resume fault-injection suites.
 */
export class InMemoryWeeklyDigestStore implements WeeklyDigestStore {
  private readonly subscribers = new Map<string, DigestSubscriberRow>();
  private readonly runs = new Map<string, DigestRunRow>();
  private readonly deliveries = new Map<string, Map<string, DigestDeliveryRow>>();
  private readonly includedBatches = new Set<string>();
  private cronState: DigestCronStateRow | null = null;

  async getSubscriber(email: string): Promise<DigestSubscriberRow | null> {
    return this.subscribers.get(email.trim().toLowerCase()) ?? null;
  }

  async getSubscriberDeliveryMeta(
    emails: readonly string[]
  ): Promise<ReadonlyMap<string, SubscriberDeliveryMeta>> {
    const result = new Map<string, SubscriberDeliveryMeta>();
    for (const raw of emails) {
      const key = raw.trim().toLowerCase();
      if (result.has(key)) continue;
      const sub = this.subscribers.get(key);
      if (sub) {
        result.set(key, {
          subscription_nonce: sub.subscription_nonce,
          display_name: sub.display_name,
        });
      }
    }
    return result;
  }

  async listSubscribers(): Promise<readonly DigestSubscriberRow[]> {
    return [...this.subscribers.values()];
  }

  async upsertSubscriber(input: {
    readonly email: string;
    readonly subscribed: boolean;
    readonly consent_source: DigestConsentSource;
    readonly display_name?: string | null;
    readonly bumpNonce?: boolean;
    readonly nowIso: string;
  }): Promise<DigestSubscriberRow> {
    const key = input.email.trim().toLowerCase();
    const existing = this.subscribers.get(key);
    const nextNonce = existing ? existing.subscription_nonce + (input.bumpNonce ? 1 : 0) : 1;
    const row: DigestSubscriberRow = {
      email: key,
      subscribed: input.subscribed,
      consent_source: existing?.consent_source ?? input.consent_source,
      subscription_nonce: nextNonce,
      display_name: input.display_name !== undefined ? input.display_name : (existing?.display_name ?? null),
      subscribed_at: input.subscribed
        ? (existing?.subscribed_at ?? input.nowIso)
        : (existing?.subscribed_at ?? null),
      unsubscribed_at: input.subscribed ? null : input.nowIso,
      suppressed_at: existing?.suppressed_at ?? null,
      suppression_reason: existing?.suppression_reason ?? null,
      updated_at: input.nowIso,
    };
    this.subscribers.set(key, row);
    return row;
  }

  async suppressSubscriber(email: string, reason: DigestSuppressionReason, nowIso: string): Promise<void> {
    const key = email.trim().toLowerCase();
    const existing = this.subscribers.get(key);
    const row: DigestSubscriberRow = {
      email: key,
      subscribed: false,
      consent_source: existing?.consent_source ?? 'self_opt_in',
      subscription_nonce: (existing?.subscription_nonce ?? 1) + 1,
      display_name: existing?.display_name ?? null,
      subscribed_at: existing?.subscribed_at ?? null,
      unsubscribed_at: nowIso,
      suppressed_at: nowIso,
      suppression_reason: reason,
      updated_at: nowIso,
    };
    this.subscribers.set(key, row);
  }

  async deleteSubscriber(email: string): Promise<void> {
    const key = email.trim().toLowerCase();
    this.subscribers.delete(key);
    for (const runMap of this.deliveries.values()) {
      runMap.delete(key);
    }
  }

  async getActiveRun(): Promise<DigestRunRow | null> {
    for (const run of this.runs.values()) {
      if (run.status === 'running' || run.status === 'partial') {
        return run;
      }
    }
    return null;
  }

  async getRunById(runId: string): Promise<DigestRunRow | null> {
    return this.runs.get(runId) ?? null;
  }

  async listRecentRuns(limit: number): Promise<readonly DigestRunRow[]> {
    return [...this.runs.values()]
      .toSorted((a, b) => b.started_at.localeCompare(a.started_at))
      .slice(0, limit);
  }

  async hasScheduledRunForWeek(weekKey: string): Promise<boolean> {
    for (const run of this.runs.values()) {
      if (run.trigger_kind === 'scheduled' && run.week_key === weekKey) {
        return true;
      }
    }
    return false;
  }

  async getLatestTerminalScheduledRun(): Promise<DigestRunRow | null> {
    const terminal = [...this.runs.values()]
      .filter(
        (r) =>
          r.trigger_kind === 'scheduled' &&
          (r.status === 'sent' || r.status === 'partial_complete' || r.status === 'skipped_empty')
      )
      .toSorted((a, b) => b.window_end.localeCompare(a.window_end));
    return terminal[0] ?? null;
  }

  async createRunWithDeliveries(
    input: CreateRunWithDeliveriesInput
  ): Promise<
    | { readonly created: true }
    | { readonly created: false; readonly reason: 'ACTIVE_RUN_EXISTS' | 'WEEK_ALREADY_SENT' }
  > {
    if (
      (input.run.status === 'running' || input.run.status === 'partial') &&
      (await this.getActiveRun()) !== null
    ) {
      return { created: false, reason: 'ACTIVE_RUN_EXISTS' };
    }
    if (input.run.trigger_kind === 'scheduled' && (await this.hasScheduledRunForWeek(input.run.week_key))) {
      return { created: false, reason: 'WEEK_ALREADY_SENT' };
    }
    this.runs.set(input.run.run_id, { ...input.run });
    const runMap = new Map<string, DigestDeliveryRow>();
    for (const email of input.recipientEmails) {
      const normalized = email.trim().toLowerCase();
      runMap.set(normalized, {
        run_id: input.run.run_id,
        email: normalized,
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
    }
    this.deliveries.set(input.run.run_id, runMap);
    return { created: true };
  }

  async acquireOrReclaimRunLease(params: {
    readonly runId: string;
    readonly leaseOwner: string;
    readonly leaseExpiresAt: string;
    readonly nowIso: string;
  }): Promise<boolean> {
    const run = this.runs.get(params.runId);
    if (!run) {
      return false;
    }
    const canAcquire =
      run.status === 'partial' ||
      (run.status === 'running' && (run.lease_expires_at === null || run.lease_expires_at < params.nowIso));
    if (!canAcquire) {
      return false;
    }
    this.runs.set(params.runId, {
      ...run,
      status: 'running',
      lease_owner: params.leaseOwner,
      lease_expires_at: params.leaseExpiresAt,
      last_heartbeat_at: params.nowIso,
      tick_count: run.tick_count + 1,
    });
    return true;
  }

  async updateRunProgress(params: {
    readonly runId: string;
    readonly status: DigestRunStatus;
    readonly sentCount: number;
    readonly failedCount: number;
    readonly errorSummary: string | null;
    readonly completedAt: string | null;
    readonly clearFrozenSnapshot?: boolean;
    readonly nowIso: string;
  }): Promise<void> {
    const run = this.runs.get(params.runId);
    if (!run) return;
    this.runs.set(params.runId, {
      ...run,
      status: params.status,
      sent_count: params.sentCount,
      failed_count: params.failedCount,
      error_summary: params.errorSummary,
      completed_at: params.completedAt,
      last_heartbeat_at: params.nowIso,
      frozen_digest_json: params.clearFrozenSnapshot ? null : run.frozen_digest_json,
    });
  }

  async listDeliveriesForRun(runId: string): Promise<readonly DigestDeliveryRow[]> {
    const runMap = this.deliveries.get(runId);
    return runMap ? [...runMap.values()] : [];
  }

  async getDeliveryStatusCounts(runId: string): Promise<DeliveryStatusCounts> {
    const counts = {
      pending: 0,
      sending: 0,
      sent: 0,
      failed_transient: 0,
      failed_permanent: 0,
    };
    const runMap = this.deliveries.get(runId);
    if (!runMap) return counts;
    for (const row of runMap.values()) {
      counts[row.status] += 1;
    }
    return counts;
  }

  async reconcileStaleSendingDeliveries(params: {
    readonly runId: string;
    readonly currentLeaseOwner: string;
    readonly staleBeforeIso: string;
    readonly mode: 'reset_transient' | 'fail_permanent';
    readonly nowIso: string;
  }): Promise<number> {
    const runMap = this.deliveries.get(params.runId);
    if (!runMap) return 0;
    let count = 0;
    for (const [email, row] of runMap.entries()) {
      if (row.status !== 'sending') continue;
      const isStale =
        row.claimed_by !== params.currentLeaseOwner ||
        (row.claimed_at !== null && row.claimed_at < params.staleBeforeIso);
      if (!isStale) continue;
      count += 1;
      if (params.mode === 'reset_transient') {
        runMap.set(email, {
          ...row,
          status: 'failed_transient',
          next_retry_at: params.nowIso,
        });
      } else {
        runMap.set(email, {
          ...row,
          status: 'failed_permanent',
          error_code: 'CRASH_AFTER_DISPATCH',
          error_message: 'Delivery lease expired after dispatch attempt',
        });
      }
    }
    return count;
  }

  async claimDeliveriesForChunk(params: {
    readonly runId: string;
    readonly leaseOwner: string;
    readonly chunkIndex: number;
    readonly limit: number;
    readonly nowIso: string;
  }): Promise<readonly DigestDeliveryRow[]> {
    const runMap = this.deliveries.get(params.runId);
    if (!runMap) return [];
    const claimed: DigestDeliveryRow[] = [];
    for (const [email, row] of runMap.entries()) {
      if (claimed.length >= params.limit) break;
      const eligible =
        row.status === 'pending' ||
        (row.status === 'failed_transient' &&
          (row.next_retry_at === null || row.next_retry_at <= params.nowIso));
      if (!eligible) continue;
      const next: DigestDeliveryRow = {
        ...row,
        status: 'sending',
        claimed_by: params.leaseOwner,
        claimed_at: params.nowIso,
        chunk_index: row.chunk_index ?? params.chunkIndex,
        attempt_count: row.attempt_count + 1,
      };
      runMap.set(email, next);
      claimed.push(next);
    }
    return claimed;
  }

  async markDeliverySent(params: {
    readonly runId: string;
    readonly email: string;
    readonly messageId: string | null;
    readonly nowIso: string;
  }): Promise<void> {
    const runMap = this.deliveries.get(params.runId);
    const key = params.email.trim().toLowerCase();
    const row = runMap?.get(key);
    if (!runMap || !row) return;
    runMap.set(key, {
      ...row,
      status: 'sent',
      provider_message_id: params.messageId,
      sent_at: params.nowIso,
      error_code: null,
      error_message: null,
    });
  }

  async markDeliveryFailed(params: {
    readonly runId: string;
    readonly email: string;
    readonly permanent: boolean;
    readonly errorCode: string;
    readonly errorMessage: string;
    readonly nextRetryAt: string | null;
  }): Promise<void> {
    const runMap = this.deliveries.get(params.runId);
    const key = params.email.trim().toLowerCase();
    const row = runMap?.get(key);
    if (!runMap || !row) return;
    runMap.set(key, {
      ...row,
      status: params.permanent ? 'failed_permanent' : 'failed_transient',
      error_code: params.errorCode,
      error_message: params.errorMessage,
      next_retry_at: params.permanent ? null : params.nextRetryAt,
    });
  }

  async recordChunkOutcomes(input: RecordChunkOutcomesInput): Promise<void> {
    for (const item of input.sent) {
      await this.markDeliverySent({
        runId: input.runId,
        email: item.email,
        messageId: item.messageId,
        nowIso: item.nowIso,
      });
    }
    for (const item of input.failed) {
      await this.markDeliveryFailed({
        runId: input.runId,
        email: item.email,
        permanent: item.permanent,
        errorCode: item.errorCode,
        errorMessage: item.errorMessage,
        nextRetryAt: item.nextRetryAt,
      });
    }
    for (const item of input.suppressions) {
      await this.suppressSubscriber(item.email, item.reason, item.nowIso);
    }
  }

  async listIncludedBatchIds(batchIds?: readonly string[]): Promise<ReadonlySet<string>> {
    if (batchIds === undefined) {
      return new Set(this.includedBatches);
    }
    const matched = new Set<string>();
    for (const id of batchIds) {
      if (this.includedBatches.has(id)) {
        matched.add(id);
      }
    }
    return matched;
  }

  async recordIncludedBatches(_runId: string, batchIds: readonly string[], _nowIso: string): Promise<void> {
    for (const id of batchIds) {
      this.includedBatches.add(id);
    }
  }

  async getCronState(): Promise<DigestCronStateRow | null> {
    return this.cronState;
  }

  async upsertCronState(state: DigestCronStateRow): Promise<void> {
    this.cronState = { ...state };
  }

  async purgeOldDeliveries(olderThanIso: string): Promise<number> {
    let purged = 0;
    for (const [runId, run] of this.runs.entries()) {
      if (run.completed_at !== null && run.completed_at < olderThanIso) {
        const delMap = this.deliveries.get(runId);
        if (delMap) {
          purged += delMap.size;
          delMap.clear();
        }
      }
    }
    return purged;
  }
}

function mapSubscriberRow(row: Record<string, unknown>): DigestSubscriberRow {
  return {
    email: String(row['email'] ?? ''),
    subscribed: Boolean(row['subscribed']),
    consent_source: (row['consent_source'] as DigestConsentSource) ?? 'self_opt_in',
    subscription_nonce: Number(row['subscription_nonce'] ?? 1),
    display_name: typeof row['display_name'] === 'string' ? row['display_name'] : null,
    subscribed_at: typeof row['subscribed_at'] === 'string' ? row['subscribed_at'] : null,
    unsubscribed_at: typeof row['unsubscribed_at'] === 'string' ? row['unsubscribed_at'] : null,
    suppressed_at: typeof row['suppressed_at'] === 'string' ? row['suppressed_at'] : null,
    suppression_reason:
      typeof row['suppression_reason'] === 'string'
        ? (row['suppression_reason'] as DigestSuppressionReason)
        : null,
    updated_at: String(row['updated_at'] ?? ''),
  };
}

function mapRunRow(row: Record<string, unknown>): DigestRunRow {
  return {
    run_id: String(row['run_id'] ?? ''),
    week_key: String(row['week_key'] ?? ''),
    trigger_kind: (row['trigger_kind'] as DigestTriggerKind) ?? 'scheduled',
    triggered_by: typeof row['triggered_by'] === 'string' ? row['triggered_by'] : null,
    window_start: String(row['window_start'] ?? ''),
    window_end: String(row['window_end'] ?? ''),
    status: (row['status'] as DigestRunStatus) ?? 'failed',
    lease_owner: typeof row['lease_owner'] === 'string' ? row['lease_owner'] : null,
    lease_expires_at: typeof row['lease_expires_at'] === 'string' ? row['lease_expires_at'] : null,
    last_heartbeat_at: typeof row['last_heartbeat_at'] === 'string' ? row['last_heartbeat_at'] : null,
    tick_count: Number(row['tick_count'] ?? 0),
    frozen_digest_json: typeof row['frozen_digest_json'] === 'string' ? row['frozen_digest_json'] : null,
    batch_count: Number(row['batch_count'] ?? 0),
    recipient_count: Number(row['recipient_count'] ?? 0),
    sent_count: Number(row['sent_count'] ?? 0),
    failed_count: Number(row['failed_count'] ?? 0),
    excluded_summary_json:
      typeof row['excluded_summary_json'] === 'string' ? row['excluded_summary_json'] : null,
    subject: String(row['subject'] ?? ''),
    error_summary: typeof row['error_summary'] === 'string' ? row['error_summary'] : null,
    started_at: String(row['started_at'] ?? ''),
    completed_at: typeof row['completed_at'] === 'string' ? row['completed_at'] : null,
  };
}

function mapDeliveryRow(row: Record<string, unknown>): DigestDeliveryRow {
  return {
    run_id: String(row['run_id'] ?? ''),
    email: String(row['email'] ?? ''),
    status: (row['status'] as DigestDeliveryStatus) ?? 'pending',
    claimed_by: typeof row['claimed_by'] === 'string' ? row['claimed_by'] : null,
    claimed_at: typeof row['claimed_at'] === 'string' ? row['claimed_at'] : null,
    chunk_index: typeof row['chunk_index'] === 'number' ? row['chunk_index'] : null,
    attempt_count: Number(row['attempt_count'] ?? 0),
    next_retry_at: typeof row['next_retry_at'] === 'string' ? row['next_retry_at'] : null,
    provider_message_id: typeof row['provider_message_id'] === 'string' ? row['provider_message_id'] : null,
    sent_at: typeof row['sent_at'] === 'string' ? row['sent_at'] : null,
    error_code: typeof row['error_code'] === 'string' ? row['error_code'] : null,
    error_message: typeof row['error_message'] === 'string' ? row['error_message'] : null,
  };
}

const SQL_IN_CLAUSE_CHUNK_SIZE = 80;
const SQL_BATCH_STATEMENT_LIMIT = 100;

/**
 * D1-backed implementation using `PluginDatabasePort` (all statements strictly scoped
 * to `plugin_weekly_digest_*`).
 */
export class SqlWeeklyDigestStore implements WeeklyDigestStore {
  constructor(private readonly db: PluginDatabasePort) {}

  private async executeBatchedStatements(
    statements: readonly PluginSqlStatement[]
  ): Promise<readonly PluginSqlRunResult[]> {
    if (statements.length === 0) {
      return [];
    }
    if (statements.length <= SQL_BATCH_STATEMENT_LIMIT) {
      return this.db.batch(statements);
    }
    const allResults: PluginSqlRunResult[] = [];
    for (let offset = 0; offset < statements.length; offset += SQL_BATCH_STATEMENT_LIMIT) {
      const slice = statements.slice(offset, offset + SQL_BATCH_STATEMENT_LIMIT);
      const batchResults = await this.db.batch(slice);
      allResults.push(...batchResults);
    }
    return allResults;
  }

  async getSubscriber(email: string): Promise<DigestSubscriberRow | null> {
    const row = await this.db.first<Record<string, unknown>>(
      'SELECT * FROM plugin_weekly_digest_subscribers WHERE email = ?',
      [email.trim().toLowerCase()],
      (r) => r
    );
    return row ? mapSubscriberRow(row) : null;
  }

  async getSubscriberDeliveryMeta(
    emails: readonly string[]
  ): Promise<ReadonlyMap<string, SubscriberDeliveryMeta>> {
    const uniqueEmails = [...new Set(emails.map((email) => email.trim().toLowerCase()))];
    const meta = new Map<string, SubscriberDeliveryMeta>();
    if (uniqueEmails.length === 0) {
      return meta;
    }
    for (let offset = 0; offset < uniqueEmails.length; offset += SQL_IN_CLAUSE_CHUNK_SIZE) {
      const slice = uniqueEmails.slice(offset, offset + SQL_IN_CLAUSE_CHUNK_SIZE);
      const placeholders = slice.map(() => '?').join(', ');
      const rows = await this.db.query<{
        readonly email: string;
        readonly subscription_nonce: number;
        readonly display_name: string | null;
      }>(
        `SELECT email, subscription_nonce, display_name FROM plugin_weekly_digest_subscribers WHERE email IN (${placeholders})`,
        slice,
        (r) => ({
          email: String(r['email'] ?? ''),
          subscription_nonce: Number(r['subscription_nonce'] ?? 1),
          display_name: typeof r['display_name'] === 'string' ? r['display_name'] : null,
        })
      );
      for (const row of rows) {
        if (row.email) {
          meta.set(row.email, {
            subscription_nonce: row.subscription_nonce,
            display_name: row.display_name,
          });
        }
      }
    }
    return meta;
  }

  async listSubscribers(): Promise<readonly DigestSubscriberRow[]> {
    const rows = await this.db.query<Record<string, unknown>>(
      'SELECT * FROM plugin_weekly_digest_subscribers ORDER BY email ASC',
      [],
      (r) => r
    );
    return rows.map(mapSubscriberRow);
  }

  async upsertSubscriber(input: {
    readonly email: string;
    readonly subscribed: boolean;
    readonly consent_source: DigestConsentSource;
    readonly display_name?: string | null;
    readonly bumpNonce?: boolean;
    readonly nowIso: string;
  }): Promise<DigestSubscriberRow> {
    const key = input.email.trim().toLowerCase();
    const existing = await this.getSubscriber(key);
    const nextNonce = existing ? existing.subscription_nonce + (input.bumpNonce ? 1 : 0) : 1;
    const displayName =
      input.display_name !== undefined ? input.display_name : (existing?.display_name ?? null);
    const subscribedAt = input.subscribed
      ? (existing?.subscribed_at ?? input.nowIso)
      : (existing?.subscribed_at ?? null);
    const unsubscribedAt = input.subscribed ? null : input.nowIso;
    await this.db.run(
      `INSERT INTO plugin_weekly_digest_subscribers (
        email, subscribed, consent_source, subscription_nonce, display_name,
        subscribed_at, unsubscribed_at, suppressed_at, suppression_reason, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET
        subscribed = excluded.subscribed,
        subscription_nonce = excluded.subscription_nonce,
        display_name = excluded.display_name,
        subscribed_at = excluded.subscribed_at,
        unsubscribed_at = excluded.unsubscribed_at,
        updated_at = excluded.updated_at`,
      [
        key,
        input.subscribed ? 1 : 0,
        existing?.consent_source ?? input.consent_source,
        nextNonce,
        displayName,
        subscribedAt,
        unsubscribedAt,
        existing?.suppressed_at ?? null,
        existing?.suppression_reason ?? null,
        input.nowIso,
      ]
    );
    return (await this.getSubscriber(key)) as DigestSubscriberRow;
  }

  async suppressSubscriber(email: string, reason: DigestSuppressionReason, nowIso: string): Promise<void> {
    const key = email.trim().toLowerCase();
    const existing = await this.getSubscriber(key);
    const nextNonce = (existing?.subscription_nonce ?? 1) + 1;
    await this.db.run(
      `INSERT INTO plugin_weekly_digest_subscribers (
        email, subscribed, consent_source, subscription_nonce, display_name,
        subscribed_at, unsubscribed_at, suppressed_at, suppression_reason, updated_at
      ) VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET
        subscribed = 0,
        subscription_nonce = excluded.subscription_nonce,
        unsubscribed_at = excluded.unsubscribed_at,
        suppressed_at = excluded.suppressed_at,
        suppression_reason = excluded.suppression_reason,
        updated_at = excluded.updated_at`,
      [
        key,
        existing?.consent_source ?? 'self_opt_in',
        nextNonce,
        existing?.display_name ?? null,
        existing?.subscribed_at ?? null,
        nowIso,
        nowIso,
        reason,
        nowIso,
      ]
    );
  }

  async deleteSubscriber(email: string): Promise<void> {
    const key = email.trim().toLowerCase();
    await this.db.batch([
      { sql: 'DELETE FROM plugin_weekly_digest_deliveries WHERE email = ?', params: [key] },
      { sql: 'DELETE FROM plugin_weekly_digest_subscribers WHERE email = ?', params: [key] },
    ]);
  }

  async getActiveRun(): Promise<DigestRunRow | null> {
    const row = await this.db.first<Record<string, unknown>>(
      "SELECT * FROM plugin_weekly_digest_runs WHERE status IN ('running', 'partial') ORDER BY started_at DESC LIMIT 1",
      [],
      (r) => r
    );
    return row ? mapRunRow(row) : null;
  }

  async getRunById(runId: string): Promise<DigestRunRow | null> {
    const row = await this.db.first<Record<string, unknown>>(
      'SELECT * FROM plugin_weekly_digest_runs WHERE run_id = ?',
      [runId],
      (r) => r
    );
    return row ? mapRunRow(row) : null;
  }

  async listRecentRuns(limit: number): Promise<readonly DigestRunRow[]> {
    const rows = await this.db.query<Record<string, unknown>>(
      'SELECT * FROM plugin_weekly_digest_runs ORDER BY started_at DESC LIMIT ?',
      [limit],
      (r) => r
    );
    return rows.map(mapRunRow);
  }

  async hasScheduledRunForWeek(weekKey: string): Promise<boolean> {
    const row = await this.db.first<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM plugin_weekly_digest_runs WHERE trigger_kind = 'scheduled' AND week_key = ?",
      [weekKey],
      (r) => ({ cnt: Number(r['cnt'] ?? 0) })
    );
    return Number(row?.cnt ?? 0) > 0;
  }

  async getLatestTerminalScheduledRun(): Promise<DigestRunRow | null> {
    const row = await this.db.first<Record<string, unknown>>(
      "SELECT * FROM plugin_weekly_digest_runs WHERE trigger_kind = 'scheduled' AND status IN ('sent', 'partial_complete', 'skipped_empty') ORDER BY window_end DESC LIMIT 1",
      [],
      (r) => r
    );
    return row ? mapRunRow(row) : null;
  }

  async createRunWithDeliveries(
    input: CreateRunWithDeliveriesInput
  ): Promise<
    | { readonly created: true }
    | { readonly created: false; readonly reason: 'ACTIVE_RUN_EXISTS' | 'WEEK_ALREADY_SENT' }
  > {
    const r = input.run;
    const statements = [
      {
        sql: `INSERT INTO plugin_weekly_digest_runs (
          run_id, week_key, trigger_kind, triggered_by, window_start, window_end, status,
          lease_owner, lease_expires_at, last_heartbeat_at, tick_count, frozen_digest_json,
          batch_count, recipient_count, sent_count, failed_count, excluded_summary_json,
          subject, error_summary, started_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          r.run_id,
          r.week_key,
          r.trigger_kind,
          r.triggered_by,
          r.window_start,
          r.window_end,
          r.status,
          r.lease_owner,
          r.lease_expires_at,
          r.last_heartbeat_at,
          r.tick_count,
          r.frozen_digest_json,
          r.batch_count,
          r.recipient_count,
          r.sent_count,
          r.failed_count,
          r.excluded_summary_json,
          r.subject,
          r.error_summary,
          r.started_at,
          r.completed_at,
        ],
      },
      ...input.recipientEmails.map((email) => ({
        sql: `INSERT INTO plugin_weekly_digest_deliveries (
          run_id, email, status, attempt_count
        ) VALUES (?, ?, 'pending', 0)`,
        params: [r.run_id, email.trim().toLowerCase()],
      })),
    ];

    try {
      await this.db.batch(statements);
      return { created: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('idx_plugin_weekly_digest_runs_scheduled_week') || msg.includes('week_key')) {
        return { created: false, reason: 'WEEK_ALREADY_SENT' };
      }
      if (msg.includes('UNIQUE constraint failed') || msg.includes('single_active_run')) {
        return { created: false, reason: 'ACTIVE_RUN_EXISTS' };
      }
      throw err;
    }
  }

  async acquireOrReclaimRunLease(params: {
    readonly runId: string;
    readonly leaseOwner: string;
    readonly leaseExpiresAt: string;
    readonly nowIso: string;
  }): Promise<boolean> {
    const res = await this.db.run(
      `UPDATE plugin_weekly_digest_runs
       SET status = 'running', lease_owner = ?, lease_expires_at = ?, last_heartbeat_at = ?, tick_count = tick_count + 1
       WHERE run_id = ?
         AND (status = 'partial' OR (status = 'running' AND (lease_expires_at IS NULL OR lease_expires_at < ?)))`,
      [params.leaseOwner, params.leaseExpiresAt, params.nowIso, params.runId, params.nowIso]
    );
    return (res.changes ?? 0) === 1;
  }

  async updateRunProgress(params: {
    readonly runId: string;
    readonly status: DigestRunStatus;
    readonly sentCount: number;
    readonly failedCount: number;
    readonly errorSummary: string | null;
    readonly completedAt: string | null;
    readonly clearFrozenSnapshot?: boolean;
    readonly nowIso: string;
  }): Promise<void> {
    if (params.clearFrozenSnapshot) {
      await this.db.run(
        `UPDATE plugin_weekly_digest_runs
         SET status = ?, sent_count = ?, failed_count = ?, error_summary = ?, completed_at = ?, last_heartbeat_at = ?, frozen_digest_json = NULL
         WHERE run_id = ?`,
        [
          params.status,
          params.sentCount,
          params.failedCount,
          params.errorSummary,
          params.completedAt,
          params.nowIso,
          params.runId,
        ]
      );
      return;
    }
    await this.db.run(
      `UPDATE plugin_weekly_digest_runs
       SET status = ?, sent_count = ?, failed_count = ?, error_summary = ?, completed_at = ?, last_heartbeat_at = ?
       WHERE run_id = ?`,
      [
        params.status,
        params.sentCount,
        params.failedCount,
        params.errorSummary,
        params.completedAt,
        params.nowIso,
        params.runId,
      ]
    );
  }

  async listDeliveriesForRun(runId: string): Promise<readonly DigestDeliveryRow[]> {
    const rows = await this.db.query<Record<string, unknown>>(
      'SELECT * FROM plugin_weekly_digest_deliveries WHERE run_id = ? ORDER BY email ASC',
      [runId],
      (r) => r
    );
    return rows.map(mapDeliveryRow);
  }

  async getDeliveryStatusCounts(runId: string): Promise<DeliveryStatusCounts> {
    const rows = await this.db.query<{ readonly status: string; readonly cnt: number }>(
      'SELECT status, COUNT(*) AS cnt FROM plugin_weekly_digest_deliveries WHERE run_id = ? GROUP BY status',
      [runId],
      (r) => ({
        status: String(r['status'] ?? ''),
        cnt: Number(r['cnt'] ?? 0),
      })
    );
    const counts = {
      pending: 0,
      sending: 0,
      sent: 0,
      failed_transient: 0,
      failed_permanent: 0,
    };
    for (const row of rows) {
      if (
        row.status === 'pending' ||
        row.status === 'sending' ||
        row.status === 'sent' ||
        row.status === 'failed_transient' ||
        row.status === 'failed_permanent'
      ) {
        counts[row.status] = row.cnt;
      }
    }
    return counts;
  }

  async reconcileStaleSendingDeliveries(params: {
    readonly runId: string;
    readonly currentLeaseOwner: string;
    readonly staleBeforeIso: string;
    readonly mode: 'reset_transient' | 'fail_permanent';
    readonly nowIso: string;
  }): Promise<number> {
    if (params.mode === 'reset_transient') {
      const res = await this.db.run(
        `UPDATE plugin_weekly_digest_deliveries
         SET status = 'failed_transient', next_retry_at = ?
         WHERE run_id = ? AND status = 'sending'
           AND (claimed_by != ? OR claimed_at < ?)`,
        [params.nowIso, params.runId, params.currentLeaseOwner, params.staleBeforeIso]
      );
      return res.changes ?? 0;
    }
    const res = await this.db.run(
      `UPDATE plugin_weekly_digest_deliveries
       SET status = 'failed_permanent', error_code = 'CRASH_AFTER_DISPATCH', error_message = 'Delivery lease expired after dispatch attempt'
       WHERE run_id = ? AND status = 'sending'
         AND (claimed_by != ? OR claimed_at < ?)`,
      [params.runId, params.currentLeaseOwner, params.staleBeforeIso]
    );
    return res.changes ?? 0;
  }

  async claimDeliveriesForChunk(params: {
    readonly runId: string;
    readonly leaseOwner: string;
    readonly chunkIndex: number;
    readonly limit: number;
    readonly nowIso: string;
  }): Promise<readonly DigestDeliveryRow[]> {
    const candidates = await this.db.query<Record<string, unknown>>(
      `SELECT * FROM plugin_weekly_digest_deliveries
       WHERE run_id = ?
         AND (status = 'pending' OR (status = 'failed_transient' AND (next_retry_at IS NULL OR next_retry_at <= ?)))
       ORDER BY email ASC
       LIMIT ?`,
      [params.runId, params.nowIso, params.limit],
      (r) => r
    );
    if (candidates.length === 0) {
      return [];
    }
    const candidateRows = candidates.map(mapDeliveryRow);
    const statements: PluginSqlStatement[] = candidateRows.map((row) => ({
      sql: `UPDATE plugin_weekly_digest_deliveries
         SET status = 'sending', claimed_by = ?, claimed_at = ?, chunk_index = COALESCE(chunk_index, ?), attempt_count = attempt_count + 1
         WHERE run_id = ? AND email = ? AND status IN ('pending', 'failed_transient')`,
      params: [params.leaseOwner, params.nowIso, params.chunkIndex, params.runId, row.email],
    }));
    const results = await this.executeBatchedStatements(statements);
    const claimed: DigestDeliveryRow[] = [];
    for (let i = 0; i < candidateRows.length; i += 1) {
      const row = candidateRows[i];
      if (!row) continue;
      if ((results[i]?.changes ?? 0) === 1) {
        claimed.push({
          ...row,
          status: 'sending',
          claimed_by: params.leaseOwner,
          claimed_at: params.nowIso,
          chunk_index: row.chunk_index ?? params.chunkIndex,
          attempt_count: row.attempt_count + 1,
        });
      }
    }
    return claimed;
  }

  async markDeliverySent(params: {
    readonly runId: string;
    readonly email: string;
    readonly messageId: string | null;
    readonly nowIso: string;
  }): Promise<void> {
    await this.db.run(
      `UPDATE plugin_weekly_digest_deliveries
       SET status = 'sent', provider_message_id = ?, sent_at = ?, error_code = NULL, error_message = NULL
       WHERE run_id = ? AND email = ?`,
      [params.messageId, params.nowIso, params.runId, params.email.trim().toLowerCase()]
    );
  }

  async markDeliveryFailed(params: {
    readonly runId: string;
    readonly email: string;
    readonly permanent: boolean;
    readonly errorCode: string;
    readonly errorMessage: string;
    readonly nextRetryAt: string | null;
  }): Promise<void> {
    await this.db.run(
      `UPDATE plugin_weekly_digest_deliveries
       SET status = ?, error_code = ?, error_message = ?, next_retry_at = ?
       WHERE run_id = ? AND email = ?`,
      [
        params.permanent ? 'failed_permanent' : 'failed_transient',
        params.errorCode,
        params.errorMessage,
        params.permanent ? null : params.nextRetryAt,
        params.runId,
        params.email.trim().toLowerCase(),
      ]
    );
  }

  async recordChunkOutcomes(input: RecordChunkOutcomesInput): Promise<void> {
    const statements: PluginSqlStatement[] = [];
    for (const item of input.sent) {
      statements.push({
        sql: `UPDATE plugin_weekly_digest_deliveries
         SET status = 'sent', provider_message_id = ?, sent_at = ?, error_code = NULL, error_message = NULL
         WHERE run_id = ? AND email = ?`,
        params: [item.messageId, item.nowIso, input.runId, item.email.trim().toLowerCase()],
      });
    }
    for (const item of input.failed) {
      statements.push({
        sql: `UPDATE plugin_weekly_digest_deliveries
         SET status = ?, error_code = ?, error_message = ?, next_retry_at = ?
         WHERE run_id = ? AND email = ?`,
        params: [
          item.permanent ? 'failed_permanent' : 'failed_transient',
          item.errorCode,
          item.errorMessage,
          item.permanent ? null : item.nextRetryAt,
          input.runId,
          item.email.trim().toLowerCase(),
        ],
      });
    }
    for (const item of input.suppressions) {
      statements.push({
        sql: `INSERT INTO plugin_weekly_digest_subscribers (
          email, subscribed, consent_source, subscription_nonce, display_name,
          subscribed_at, unsubscribed_at, suppressed_at, suppression_reason, updated_at
        ) VALUES (?, 0, 'self_opt_in', 2, NULL, NULL, ?, ?, ?, ?)
        ON CONFLICT(email) DO UPDATE SET
          subscribed = 0,
          subscription_nonce = plugin_weekly_digest_subscribers.subscription_nonce + 1,
          unsubscribed_at = excluded.unsubscribed_at,
          suppressed_at = excluded.suppressed_at,
          suppression_reason = excluded.suppression_reason,
          updated_at = excluded.updated_at`,
        params: [item.email.trim().toLowerCase(), item.nowIso, item.nowIso, item.reason, item.nowIso],
      });
    }
    await this.executeBatchedStatements(statements);
  }

  async listIncludedBatchIds(batchIds?: readonly string[]): Promise<ReadonlySet<string>> {
    if (batchIds === undefined) {
      const rows = await this.db.query<{ batch_id: string }>(
        'SELECT batch_id FROM plugin_weekly_digest_included_batches',
        [],
        (r) => ({ batch_id: String(r['batch_id'] ?? '') })
      );
      return new Set(rows.map((r) => r.batch_id));
    }
    const uniqueBatchIds = [...new Set(batchIds)];
    if (uniqueBatchIds.length === 0) {
      return new Set();
    }
    const matched = new Set<string>();
    for (let offset = 0; offset < uniqueBatchIds.length; offset += SQL_IN_CLAUSE_CHUNK_SIZE) {
      const slice = uniqueBatchIds.slice(offset, offset + SQL_IN_CLAUSE_CHUNK_SIZE);
      const placeholders = slice.map(() => '?').join(', ');
      const rows = await this.db.query<{ batch_id: string }>(
        `SELECT DISTINCT batch_id FROM plugin_weekly_digest_included_batches WHERE batch_id IN (${placeholders})`,
        slice,
        (r) => ({ batch_id: String(r['batch_id'] ?? '') })
      );
      for (const row of rows) {
        matched.add(row.batch_id);
      }
    }
    return matched;
  }

  async recordIncludedBatches(runId: string, batchIds: readonly string[], nowIso: string): Promise<void> {
    if (batchIds.length === 0) return;
    await this.db.batch(
      batchIds.map((batchId) => ({
        sql: 'INSERT OR IGNORE INTO plugin_weekly_digest_included_batches (run_id, batch_id, included_at) VALUES (?, ?, ?)',
        params: [runId, batchId, nowIso],
      }))
    );
  }

  async getCronState(): Promise<DigestCronStateRow | null> {
    const row = await this.db.first<Record<string, unknown>>(
      'SELECT * FROM plugin_weekly_digest_cron_state WHERE id = 1',
      [],
      (r) => r
    );
    if (!row) return null;
    return {
      last_tick_at: typeof row['last_tick_at'] === 'string' ? row['last_tick_at'] : null,
      last_cron_expr: typeof row['last_cron_expr'] === 'string' ? row['last_cron_expr'] : null,
      observed_interval_minutes:
        typeof row['observed_interval_minutes'] === 'number' ? row['observed_interval_minutes'] : null,
      last_outcome: typeof row['last_outcome'] === 'string' ? row['last_outcome'] : null,
      last_skip_reason: typeof row['last_skip_reason'] === 'string' ? row['last_skip_reason'] : null,
      next_scheduled_send_utc:
        typeof row['next_scheduled_send_utc'] === 'string' ? row['next_scheduled_send_utc'] : null,
      updated_at: String(row['updated_at'] ?? ''),
    };
  }

  async upsertCronState(state: DigestCronStateRow): Promise<void> {
    await this.db.run(
      `INSERT INTO plugin_weekly_digest_cron_state (
        id, last_tick_at, last_cron_expr, observed_interval_minutes,
        last_outcome, last_skip_reason, next_scheduled_send_utc, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        last_tick_at = excluded.last_tick_at,
        last_cron_expr = excluded.last_cron_expr,
        observed_interval_minutes = excluded.observed_interval_minutes,
        last_outcome = excluded.last_outcome,
        last_skip_reason = excluded.last_skip_reason,
        next_scheduled_send_utc = excluded.next_scheduled_send_utc,
        updated_at = excluded.updated_at`,
      [
        state.last_tick_at,
        state.last_cron_expr,
        state.observed_interval_minutes,
        state.last_outcome,
        state.last_skip_reason,
        state.next_scheduled_send_utc,
        state.updated_at,
      ]
    );
  }

  async purgeOldDeliveries(olderThanIso: string): Promise<number> {
    const res = await this.db.run(
      `DELETE FROM plugin_weekly_digest_deliveries
       WHERE run_id IN (
         SELECT run_id FROM plugin_weekly_digest_runs
         WHERE completed_at IS NOT NULL AND completed_at < ?
       )`,
      [olderThanIso]
    );
    return res.changes ?? 0;
  }
}
