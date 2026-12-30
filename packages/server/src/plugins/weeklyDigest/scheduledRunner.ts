import type {
  CompiledWeeklyDigest,
  KinloomServerPluginScheduledContext,
  KinloomServerPorts,
  PluginDatabasePort,
} from '@kinloom/core';
import {
  type FrozenDigestSnapshot,
  isDueForScheduledDigest,
  processDigestRunChunk,
} from './deliveryEngine.js';
import { compileLiveDigest, type DigestCompilerDeps } from './digestCompiler.js';
import {
  isValidHttpsOrigin,
  loadWeeklyDigestSettings,
  type WeeklyDigestSettingsOptions,
} from './pluginSettings.js';
import type { DigestRunRow, WeeklyDigestStore } from './store.js';

export interface WeeklyDigestScheduledRunnerDeps {
  readonly siteOrigin?: string | undefined;
  readonly settingsOptions: WeeklyDigestSettingsOptions;
  readonly compilerDeps: DigestCompilerDeps;
  readonly resolveStore: (pluginDb?: PluginDatabasePort) => WeeklyDigestStore;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly sleepImpl?: ((ms: number) => Promise<void>) | undefined;
}

export async function resolveActiveDigestRecipients(
  repository: KinloomServerPorts['repository'],
  store: WeeklyDigestStore
): Promise<string[]> {
  const [activeUsers, subscribers] = await Promise.all([repository.listUsers(), store.listSubscribers()]);
  const activeEmails = new Set(activeUsers.map((u) => u.email.trim().toLowerCase()));
  return subscribers
    .filter((s) => s.subscribed && !s.suppressed_at && activeEmails.has(s.email))
    .map((s) => s.email);
}

export type BuildDigestRunRowParams =
  | {
      readonly kind: 'skipped_empty';
      readonly runId: string;
      readonly weekKey: string;
      readonly triggerKind: 'scheduled' | 'manual' | 'manual_force';
      readonly triggeredBy: string;
      readonly windowStart: string;
      readonly windowEnd: string;
      readonly nowIso: string;
      readonly subject: string;
      readonly excludedSummary: CompiledWeeklyDigest['excluded_summary'];
    }
  | {
      readonly kind: 'partial';
      readonly runId: string;
      readonly weekKey: string;
      readonly triggerKind: 'scheduled' | 'manual' | 'manual_force';
      readonly triggeredBy: string;
      readonly windowStart: string;
      readonly windowEnd: string;
      readonly nowIso: string;
      readonly subject: string;
      readonly excludedSummary: CompiledWeeklyDigest['excluded_summary'];
      readonly frozen: FrozenDigestSnapshot;
      readonly recipientCount: number;
    };

export function buildDigestRunRow(params: BuildDigestRunRowParams): DigestRunRow {
  if (params.kind === 'skipped_empty') {
    return {
      run_id: params.runId,
      week_key: params.weekKey,
      trigger_kind: params.triggerKind,
      triggered_by: params.triggeredBy,
      window_start: params.windowStart,
      window_end: params.windowEnd,
      status: 'skipped_empty',
      lease_owner: null,
      lease_expires_at: null,
      last_heartbeat_at: params.nowIso,
      tick_count: 1,
      frozen_digest_json: null,
      batch_count: 0,
      recipient_count: 0,
      sent_count: 0,
      failed_count: 0,
      excluded_summary_json: JSON.stringify(params.excludedSummary),
      subject: params.subject,
      error_summary: null,
      started_at: params.nowIso,
      completed_at: params.nowIso,
    };
  }

  return {
    run_id: params.runId,
    week_key: params.weekKey,
    trigger_kind: params.triggerKind,
    triggered_by: params.triggeredBy,
    window_start: params.windowStart,
    window_end: params.windowEnd,
    status: 'partial',
    lease_owner: null,
    lease_expires_at: null,
    last_heartbeat_at: params.nowIso,
    tick_count: 0,
    frozen_digest_json: JSON.stringify(params.frozen),
    batch_count: params.frozen.includedBatchIds.length,
    recipient_count: params.recipientCount,
    sent_count: 0,
    failed_count: 0,
    excluded_summary_json: JSON.stringify(params.excludedSummary),
    subject: params.subject,
    error_summary: null,
    started_at: params.nowIso,
    completed_at: null,
  };
}

export async function handleWeeklyDigestScheduled(
  deps: WeeklyDigestScheduledRunnerDeps,
  ctx: KinloomServerPluginScheduledContext
): Promise<void> {
  const settings = await loadWeeklyDigestSettings(
    deps.settingsOptions,
    ctx.ports,
    ctx.derivePluginSigningKey
  );
  if (!settings.enabled) {
    return;
  }
  const store = deps.resolveStore(ctx.pluginDb);
  const nowDate = ctx.ports.clock.now();
  const nowIso = nowDate.toISOString();
  const siteOrigin = ctx.siteOrigin ?? deps.siteOrigin;
  if (!isValidHttpsOrigin(siteOrigin)) {
    await store.upsertCronState({
      last_tick_at: nowIso,
      last_cron_expr: ctx.cron,
      observed_interval_minutes: null,
      last_outcome: 'skipped',
      last_skip_reason: 'MISCONFIGURED_SITE_ORIGIN',
      next_scheduled_send_utc: null,
      updated_at: nowIso,
    });
    return;
  }
  if (!settings.hmacPrimary) {
    await store.upsertCronState({
      last_tick_at: nowIso,
      last_cron_expr: ctx.cron,
      observed_interval_minutes: null,
      last_outcome: 'skipped',
      last_skip_reason: 'MISCONFIGURED_HMAC_SECRET',
      next_scheduled_send_utc: null,
      updated_at: nowIso,
    });
    return;
  }

  const activeRun = await store.getActiveRun();
  if (activeRun) {
    await processDigestRunChunk({
      store,
      run: activeRun,
      provider: settings.deliveryProvider,
      fromEmail: settings.fromEmail,
      fromName: settings.fromName,
      replyToEmail: settings.replyToEmail,
      siteOrigin,
      hmacSecret: settings.hmacPrimary,
      resendApiKey: settings.resendApiKey,
      emailSender: ctx.ports.emailSender,
      leaseOwner: `cron-${nowDate.getTime()}`,
      nowDate,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps.sleepImpl ? { sleepImpl: deps.sleepImpl } : {}),
    });
    await store.upsertCronState({
      last_tick_at: nowIso,
      last_cron_expr: ctx.cron,
      observed_interval_minutes: null,
      last_outcome: 'resumed_active_run',
      last_skip_reason: null,
      next_scheduled_send_utc: null,
      updated_at: nowIso,
    });
    return;
  }

  const { due, weekKey } = isDueForScheduledDigest({
    nowDate,
    timeZone: settings.scheduleTimezone,
    scheduleDayLocal: settings.scheduleDayLocal,
    scheduleHourLocal: settings.scheduleHourLocal,
  });

  if (!due || (await store.hasScheduledRunForWeek(weekKey))) {
    await store.upsertCronState({
      last_tick_at: nowIso,
      last_cron_expr: ctx.cron,
      observed_interval_minutes: null,
      last_outcome: 'idle',
      last_skip_reason: due ? 'WEEK_ALREADY_SENT' : 'NOT_DUE',
      next_scheduled_send_utc: null,
      updated_at: nowIso,
    });
    return;
  }

  const prevRun = await store.getLatestTerminalScheduledRun();
  const maxLookbackIso = new Date(nowDate.getTime() - 14 * 86_400_000).toISOString();
  const defaultStartIso = new Date(nowDate.getTime() - 7 * 86_400_000).toISOString();
  const windowStart = prevRun && prevRun.window_end > maxLookbackIso ? prevRun.window_end : defaultStartIso;

  const { digest, rendered } = await compileLiveDigest(
    deps.compilerDeps,
    ctx.ports,
    ctx.siteConfig,
    ctx.mode ?? 'private',
    store,
    {
      windowStart,
      windowEnd: nowIso,
      triggerKind: 'scheduled',
      skipCompileWhenNoRevisions: true,
      settings,
    }
  );

  if (digest.isEmpty) {
    await store.createRunWithDeliveries({
      run: buildDigestRunRow({
        kind: 'skipped_empty',
        runId: `run_${nowDate.getTime()}`,
        weekKey,
        triggerKind: 'scheduled',
        triggeredBy: 'cron',
        windowStart,
        windowEnd: nowIso,
        nowIso,
        subject: rendered.subject,
        excludedSummary: digest.excluded_summary,
      }),
      recipientEmails: [],
    });
    return;
  }

  const recipients = await resolveActiveDigestRecipients(ctx.ports.repository, store);
  if (recipients.length === 0) return;

  const frozen: FrozenDigestSnapshot = {
    subject: rendered.subject,
    htmlTemplate: rendered.html,
    textTemplate: rendered.text,
    includedBatchIds: digest.includedBatchIds,
  };
  const newRun = buildDigestRunRow({
    kind: 'partial',
    runId: `run_${nowDate.getTime()}`,
    weekKey,
    triggerKind: 'scheduled',
    triggeredBy: 'cron',
    windowStart,
    windowEnd: nowIso,
    nowIso,
    subject: rendered.subject,
    excludedSummary: digest.excluded_summary,
    frozen,
    recipientCount: recipients.length,
  });

  const created = await store.createRunWithDeliveries({
    run: newRun,
    recipientEmails: recipients,
  });
  if (created.created) {
    await processDigestRunChunk({
      store,
      run: newRun,
      provider: settings.deliveryProvider,
      fromEmail: settings.fromEmail,
      fromName: settings.fromName,
      replyToEmail: settings.replyToEmail,
      siteOrigin,
      hmacSecret: settings.hmacPrimary,
      resendApiKey: settings.resendApiKey,
      emailSender: ctx.ports.emailSender,
      leaseOwner: `cron-${nowDate.getTime()}`,
      nowDate,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps.sleepImpl ? { sleepImpl: deps.sleepImpl } : {}),
    });
  }
}
