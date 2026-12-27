/**
 * Fault-tolerant digest delivery runner, DST-safe timezone scheduler,
 * lease/CAS recovery, stale-'sending' reconciliation, and bounded retries.
 */

import type { EmailSender } from '@kinloom/core';
import { applyRecipientSalutation } from './emailTemplate.js';
import { RESEND_MAX_BATCH_SIZE, sendResendEmailBatch } from './resendSender.js';
import type {
  DeliveryFailedOutcome,
  DeliverySentOutcome,
  DigestRunRow,
  SubscriberSuppressionOutcome,
  WeeklyDigestStore,
} from './store.js';
import { sanitizeDigestError, signDigestToken } from './unsubscribeToken.js';

export type DigestDeliveryProvider = 'cloudflare_email' | 'resend';

export const LEASE_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const RUN_RESUME_DEADLINE_MS = 48 * 60 * 60 * 1000; // 48 hours
export const CLOUDFLARE_CHUNK_LIMIT = 10;
export const CLOUDFLARE_SEND_CONCURRENCY = 4;
export const MAX_DELIVERY_ATTEMPTS = 3;
const RETRY_BACKOFF_MS = [15 * 60 * 1000, 60 * 60 * 1000, 4 * 60 * 60 * 1000] as const;

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

export interface FrozenDigestSnapshot {
  readonly subject: string;
  readonly htmlTemplate: string;
  readonly textTemplate: string;
  readonly includedBatchIds: readonly string[];
}

export interface ProcessRunChunkOptions {
  readonly store: WeeklyDigestStore;
  readonly run: DigestRunRow;
  readonly provider: DigestDeliveryProvider;
  readonly fromEmail: string;
  readonly fromName: string;
  readonly replyToEmail?: string | null;
  readonly siteOrigin: string;
  readonly hmacSecret: string;
  readonly resendApiKey?: string | null;
  readonly emailSender?: EmailSender;
  readonly leaseOwner: string;
  readonly nowDate: Date;
  readonly fetchImpl?: typeof fetch;
  readonly sleepImpl?: (ms: number) => Promise<void>;
  readonly wallClockBudgetMs?: number;
  readonly nowMsImpl?: () => number;
  readonly cloudflareSendConcurrency?: number;
}

export interface ProcessRunChunkResult {
  readonly acquired: boolean;
  readonly status: DigestRunRow['status'];
  readonly processedCount: number;
  readonly sentCount: number;
  readonly failedCount: number;
}

/**
 * Compute ISO week key (`YYYY-Www`) in the given IANA timezone.
 */
export function computeLocalIsoWeekKey(date: Date, timeZone: string): string {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = fmt.formatToParts(date);
  const year = Number(parts.find((p) => p.type === 'year')?.value ?? date.getUTCFullYear());
  const month = Number(parts.find((p) => p.type === 'month')?.value ?? date.getUTCMonth() + 1);
  const day = Number(parts.find((p) => p.type === 'day')?.value ?? date.getUTCDate());

  const utcDate = new Date(Date.UTC(year, month - 1, day));
  const dayNum = utcDate.getUTCDay() || 7;
  utcDate.setUTCDate(utcDate.getUTCDate() + 4 - dayNum);
  const isoYear = utcDate.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const weekNo = Math.ceil(((utcDate.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${isoYear}-W${String(weekNo).padStart(2, '0')}`;
}

const DAY_INDEX_MAP: Readonly<Record<string, number>> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

/**
 * Check whether `nowDate` is within the 48-hour catch-up window after the target
 * local day/hour in `timeZone` (DST-safe via `Intl.DateTimeFormat`).
 */
export function isDueForScheduledDigest(params: {
  readonly nowDate: Date;
  readonly timeZone: string;
  readonly scheduleDayLocal: string;
  readonly scheduleHourLocal: number;
}): { readonly due: boolean; readonly weekKey: string } {
  const weekKey = computeLocalIsoWeekKey(params.nowDate, params.timeZone);
  const targetDay = DAY_INDEX_MAP[params.scheduleDayLocal.toLowerCase()] ?? 0;
  const targetHour = Math.max(0, Math.min(23, Math.trunc(params.scheduleHourLocal)));

  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: params.timeZone,
    weekday: 'long',
    hour: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(params.nowDate);
  const weekdayStr = (parts.find((p) => p.type === 'weekday')?.value ?? 'sunday').toLowerCase();
  const localDay = DAY_INDEX_MAP[weekdayStr] ?? 0;
  const rawHour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const localHour = rawHour === 24 ? 0 : rawHour;

  // Hours elapsed since targetDay @ targetHour in the current 7-day cycle (0..167)
  const currentWeekHour = localDay * 24 + localHour;
  const targetWeekHour = targetDay * 24 + targetHour;
  const elapsedHours = (currentWeekHour - targetWeekHour + 168) % 168;

  return { due: elapsedHours < 48, weekKey };
}

export async function processDigestRunChunk(options: ProcessRunChunkOptions): Promise<ProcessRunChunkResult> {
  const nowIso = options.nowDate.toISOString();
  const nowMs = options.nowDate.getTime();
  const startedAtMs = Date.parse(options.run.started_at);

  // Finalize runs older than 48h cleanly to partial_complete
  if (Number.isFinite(startedAtMs) && nowMs - startedAtMs >= RUN_RESUME_DEADLINE_MS) {
    const counts = await options.store.getDeliveryStatusCounts(options.run.run_id);
    const sentCount = counts.sent;
    const failedCount = counts.pending + counts.sending + counts.failed_transient + counts.failed_permanent;
    await options.store.updateRunProgress({
      runId: options.run.run_id,
      status: sentCount > 0 ? 'partial_complete' : 'failed',
      sentCount,
      failedCount,
      errorSummary: 'Resume deadline exceeded',
      completedAt: nowIso,
      clearFrozenSnapshot: true,
      nowIso,
    });
    return {
      acquired: true,
      status: sentCount > 0 ? 'partial_complete' : 'failed',
      processedCount: 0,
      sentCount,
      failedCount,
    };
  }

  const leaseExpiresAt = new Date(nowMs + LEASE_TTL_MS).toISOString();
  const acquired = await options.store.acquireOrReclaimRunLease({
    runId: options.run.run_id,
    leaseOwner: options.leaseOwner,
    leaseExpiresAt,
    nowIso,
  });

  if (!acquired) {
    return {
      acquired: false,
      status: options.run.status,
      processedCount: 0,
      sentCount: options.run.sent_count,
      failedCount: options.run.failed_count,
    };
  }

  // Reconcile stale 'sending' rows from any crashed prior lease
  const staleBeforeIso = new Date(nowMs - LEASE_TTL_MS).toISOString();
  await options.store.reconcileStaleSendingDeliveries({
    runId: options.run.run_id,
    currentLeaseOwner: options.leaseOwner,
    staleBeforeIso,
    mode: options.provider === 'resend' ? 'reset_transient' : 'fail_permanent',
    nowIso,
  });

  let snapshot: FrozenDigestSnapshot | null = null;
  if (options.run.frozen_digest_json) {
    try {
      snapshot = JSON.parse(options.run.frozen_digest_json) as FrozenDigestSnapshot;
    } catch {
      snapshot = null;
    }
  }

  if (!snapshot) {
    await options.store.updateRunProgress({
      runId: options.run.run_id,
      status: 'failed',
      sentCount: options.run.sent_count,
      failedCount: options.run.recipient_count - options.run.sent_count,
      errorSummary: 'Missing frozen digest snapshot',
      completedAt: nowIso,
      clearFrozenSnapshot: true,
      nowIso,
    });
    return {
      acquired: true,
      status: 'failed',
      processedCount: 0,
      sentCount: options.run.sent_count,
      failedCount: options.run.recipient_count - options.run.sent_count,
    };
  }

  const chunkLimit = options.provider === 'resend' ? RESEND_MAX_BATCH_SIZE : CLOUDFLARE_CHUNK_LIMIT;
  const claimed = await options.store.claimDeliveriesForChunk({
    runId: options.run.run_id,
    leaseOwner: options.leaseOwner,
    chunkIndex: options.run.tick_count,
    limit: chunkLimit,
    nowIso,
  });

  const nowUnixSeconds = Math.floor(nowMs / 1000);
  const startWallMs = (options.nowMsImpl ?? Date.now)();
  const wallBudgetMs = options.wallClockBudgetMs ?? 20_000;

  if (claimed.length > 0) {
    const subscriberMeta = await options.store.getSubscriberDeliveryMeta(claimed.map((row) => row.email));
    const normalizedSiteOrigin = stripTrailingSlashes(options.siteOrigin);

    if (options.provider === 'resend') {
      const apiKey = options.resendApiKey ?? '';
      const batchItems = [];
      for (const row of claimed) {
        const sub = subscriberMeta.get(row.email);
        const nonce = sub?.subscription_nonce ?? 1;
        const token = await signDigestToken(
          {
            purpose: 'unsub',
            canonicalOrigin: options.siteOrigin,
            email: row.email,
            subscriptionNonce: nonce,
            issuedAtUnix: nowUnixSeconds,
          },
          options.hmacSecret
        );
        const unsubUrl = `${normalizedSiteOrigin}/api/plugins/weekly-digest/unsubscribe?token=${encodeURIComponent(token)}`;
        const personalized = applyRecipientSalutation({
          html: snapshot.htmlTemplate.replaceAll('{{UNSUBSCRIBE_URL}}', unsubUrl),
          text: snapshot.textTemplate.replaceAll('{{UNSUBSCRIBE_URL}}', unsubUrl),
          displayName: sub?.display_name,
        });
        batchItems.push({
          to: row.email,
          from: options.fromEmail,
          fromName: options.fromName,
          ...(options.replyToEmail ? { replyTo: options.replyToEmail } : {}),
          subject: snapshot.subject,
          html: personalized.html,
          text: personalized.text,
          headers: {
            'List-Unsubscribe': `<${unsubUrl}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
        });
      }

      const chunkIdx = claimed[0]?.chunk_index ?? options.run.tick_count;
      const outcomes = await sendResendEmailBatch({
        apiKey,
        runId: options.run.run_id,
        chunkIndex: chunkIdx,
        items: batchItems,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.sleepImpl ? { sleepImpl: options.sleepImpl } : {}),
      });

      const sentOutcomes: DeliverySentOutcome[] = [];
      const failedOutcomes: DeliveryFailedOutcome[] = [];
      const suppressions: SubscriberSuppressionOutcome[] = [];

      for (let i = 0; i < outcomes.length; i += 1) {
        const out = outcomes[i];
        const row = claimed[i];
        if (!out || !row) continue;
        if (out.ok) {
          sentOutcomes.push({
            email: row.email,
            messageId: out.messageId ?? null,
            nowIso,
          });
        } else {
          const exhausted = row.attempt_count >= MAX_DELIVERY_ATTEMPTS;
          const permanent = Boolean(out.permanent) || exhausted;
          const backoffMs =
            RETRY_BACKOFF_MS[Math.min(row.attempt_count - 1, RETRY_BACKOFF_MS.length - 1)] ??
            RETRY_BACKOFF_MS[2];
          failedOutcomes.push({
            email: row.email,
            permanent,
            errorCode: out.errorCode ?? 'RESEND_ERROR',
            errorMessage: sanitizeDigestError(out.errorMessage ?? 'Delivery failed'),
            nextRetryAt: permanent ? null : new Date(nowMs + backoffMs).toISOString(),
          });
          if (out.suppress) {
            suppressions.push({
              email: row.email,
              reason: 'provider_suppressed',
              nowIso,
            });
          }
        }
      }

      await options.store.recordChunkOutcomes({
        runId: options.run.run_id,
        sent: sentOutcomes,
        failed: failedOutcomes,
        suppressions,
      });
    } else {
      // cloudflare_email: bounded concurrency, guarded by wall-clock budget
      const sentOutcomes: DeliverySentOutcome[] = [];
      const failedOutcomes: DeliveryFailedOutcome[] = [];
      const rawConcurrency = options.cloudflareSendConcurrency ?? CLOUDFLARE_SEND_CONCURRENCY;
      const maxConcurrency = Math.max(
        1,
        Math.min(
          CLOUDFLARE_CHUNK_LIMIT,
          Number.isFinite(rawConcurrency) ? Math.floor(rawConcurrency) : CLOUDFLARE_SEND_CONCURRENCY
        )
      );
      const workerCount = Math.min(maxConcurrency, claimed.length);
      let nextIndex = 0;
      let aborted = false;

      const sendSingleRecipient = async (row: (typeof claimed)[number]): Promise<void> => {
        if ((options.nowMsImpl ?? Date.now)() - startWallMs >= wallBudgetMs) {
          failedOutcomes.push({
            email: row.email,
            permanent: false,
            errorCode: 'WALL_CLOCK_BUDGET',
            errorMessage: 'Deferred to next tick due to wall-clock budget',
            nextRetryAt: nowIso,
          });
          return;
        }
        const sub = subscriberMeta.get(row.email);
        const nonce = sub?.subscription_nonce ?? 1;
        const token = await signDigestToken(
          {
            purpose: 'unsub',
            canonicalOrigin: options.siteOrigin,
            email: row.email,
            subscriptionNonce: nonce,
            issuedAtUnix: nowUnixSeconds,
          },
          options.hmacSecret
        );
        const unsubUrl = `${normalizedSiteOrigin}/api/plugins/weekly-digest/unsubscribe?token=${encodeURIComponent(token)}`;
        try {
          if (!options.emailSender?.sendEmail) {
            throw new Error('EmailSender.sendEmail is not configured');
          }
          const personalized = applyRecipientSalutation({
            html: snapshot.htmlTemplate.replaceAll('{{UNSUBSCRIBE_URL}}', unsubUrl),
            text: snapshot.textTemplate.replaceAll('{{UNSUBSCRIBE_URL}}', unsubUrl),
            displayName: sub?.display_name,
          });
          const res = await options.emailSender.sendEmail({
            to: row.email,
            from: options.fromEmail,
            fromName: options.fromName,
            ...(options.replyToEmail ? { replyTo: options.replyToEmail } : {}),
            subject: snapshot.subject,
            html: personalized.html,
            text: personalized.text,
            headers: {
              'List-Unsubscribe': `<${unsubUrl}>`,
              'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
            },
          });
          sentOutcomes.push({
            email: row.email,
            messageId: res.messageId ?? null,
            nowIso,
          });
        } catch (err) {
          const msg = sanitizeDigestError(err);
          const permanent =
            /E_RECIPIENT_|not configured/i.test(msg) || row.attempt_count >= MAX_DELIVERY_ATTEMPTS;
          const backoffMs =
            RETRY_BACKOFF_MS[Math.min(row.attempt_count - 1, RETRY_BACKOFF_MS.length - 1)] ??
            RETRY_BACKOFF_MS[2];
          failedOutcomes.push({
            email: row.email,
            permanent,
            errorCode: 'CLOUDFLARE_EMAIL_ERROR',
            errorMessage: msg,
            nextRetryAt: permanent ? null : new Date(nowMs + backoffMs).toISOString(),
          });
        }
      };

      const runWorker = async (): Promise<void> => {
        while (!aborted) {
          const idx = nextIndex;
          if (idx >= claimed.length) {
            return;
          }
          nextIndex += 1;
          const row = claimed[idx];
          if (!row) continue;
          try {
            await sendSingleRecipient(row);
          } catch (err) {
            aborted = true;
            throw err;
          }
        }
      };

      const activeWorkers: Array<Promise<void>> = [];
      try {
        for (let i = 0; i < workerCount; i += 1) {
          activeWorkers.push(runWorker());
        }
        await Promise.all(activeWorkers);
      } finally {
        await Promise.allSettled(activeWorkers);
        if (sentOutcomes.length > 0 || failedOutcomes.length > 0) {
          await options.store.recordChunkOutcomes({
            runId: options.run.run_id,
            sent: sentOutcomes,
            failed: failedOutcomes,
            suppressions: [],
          });
        }
      }
    }
  }

  // Re-tally all deliveries to compute next run state
  const counts = await options.store.getDeliveryStatusCounts(options.run.run_id);
  const sentCount = counts.sent;
  const permFailedCount = counts.failed_permanent;
  const remainingCount = counts.pending + counts.sending + counts.failed_transient;

  // Record included_batches ONLY once sent_count > 0
  if (sentCount > 0 && snapshot.includedBatchIds.length > 0) {
    await options.store.recordIncludedBatches(options.run.run_id, snapshot.includedBatchIds, nowIso);
  }

  let nextStatus: DigestRunRow['status'];
  let completedAt: string | null = null;
  let clearFrozen = false;
  let errorSummary: string | null = null;

  if (remainingCount > 0) {
    nextStatus = 'partial';
  } else if (permFailedCount === 0) {
    nextStatus = 'sent';
    completedAt = nowIso;
    clearFrozen = true;
  } else if (sentCount > 0) {
    nextStatus = 'partial_complete';
    completedAt = nowIso;
    clearFrozen = true;
    errorSummary = `${permFailedCount} recipient(s) failed permanently`;
  } else {
    nextStatus = 'failed';
    completedAt = nowIso;
    clearFrozen = true;
    errorSummary = 'All recipient deliveries failed';
  }

  await options.store.updateRunProgress({
    runId: options.run.run_id,
    status: nextStatus,
    sentCount,
    failedCount: permFailedCount,
    errorSummary,
    completedAt,
    clearFrozenSnapshot: clearFrozen,
    nowIso,
  });

  return {
    acquired: true,
    status: nextStatus,
    processedCount: claimed.length,
    sentCount,
    failedCount: permFailedCount,
  };
}
