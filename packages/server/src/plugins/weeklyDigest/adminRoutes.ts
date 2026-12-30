import type { KinloomServerPlugin, KinloomServerPluginContext, PluginDatabasePort } from '@kinloom/core';
import {
  computeLocalIsoWeekKey,
  type FrozenDigestSnapshot,
  processDigestRunChunk,
} from './deliveryEngine.js';
import { compileLiveDigest, type DigestCompilerDeps } from './digestCompiler.js';
import { jsonResp } from './httpHelpers.js';
import {
  isValidHttpsOrigin,
  loadWeeklyDigestSettings,
  type WeeklyDigestSettingsOptions,
} from './pluginSettings.js';
import { sendResendEmailBatch } from './resendSender.js';
import { buildDigestRunRow, resolveActiveDigestRecipients } from './scheduledRunner.js';
import type { WeeklyDigestStore } from './store.js';
import { isValidBareEmailAddress } from './unsubscribeToken.js';

export interface WeeklyDigestAdminRoutesDeps {
  readonly siteOrigin?: string | undefined;
  readonly settingsOptions: WeeklyDigestSettingsOptions;
  readonly compilerDeps: DigestCompilerDeps;
  readonly resolveStore: (pluginDb?: PluginDatabasePort) => WeeklyDigestStore;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly sleepImpl?: ((ms: number) => Promise<void>) | undefined;
}

export function createWeeklyDigestAdminRoutes(
  deps: WeeklyDigestAdminRoutesDeps
): NonNullable<KinloomServerPlugin['routes']> {
  const sendTestTimestamps = new Map<string, number[]>();
  let lastManualSendMs = 0;

  return [
    {
      method: 'GET',
      pathPrefix: '/api/plugins/weekly-digest/preview',
      minRole: 'admin',
      handle: async (ctx: KinloomServerPluginContext) => {
        const store = deps.resolveStore(ctx.pluginDb);
        const nowIso = ctx.ports.clock.nowIso();
        const prevRun = await store.getLatestTerminalScheduledRun();
        const windowStart =
          prevRun?.window_end ?? new Date(ctx.ports.clock.now().getTime() - 7 * 86_400_000).toISOString();
        const { digest, rendered } = await compileLiveDigest(
          deps.compilerDeps,
          ctx.ports,
          ctx.siteConfig,
          ctx.mode ?? 'private',
          store,
          {
            windowStart,
            windowEnd: nowIso,
            triggerKind: 'manual',
          }
        );
        return jsonResp({
          digest,
          html: rendered.html,
          text: rendered.text,
          subject: rendered.subject,
          html_bytes: rendered.htmlBytes,
          trimmed_count: rendered.trimmedCount,
        });
      },
    },
    {
      method: 'POST',
      pathPrefix: '/api/plugins/weekly-digest/send-test',
      minRole: 'admin',
      handle: async (ctx: KinloomServerPluginContext) => {
        if (ctx.principal.kind !== 'user') {
          return jsonResp({ error: { code: 'FORBIDDEN', message: 'User session required' } }, 403);
        }
        const adminEmail = ctx.principal.email.trim().toLowerCase();
        const nowMs = ctx.ports.clock.now().getTime();
        const recent = (sendTestTimestamps.get(adminEmail) ?? []).filter((t) => nowMs - t < 3_600_000);
        if (recent.length >= 5) {
          return jsonResp(
            { error: { code: 'RATE_LIMITED', message: 'Max 5 test emails per hour per admin' } },
            429
          );
        }
        recent.push(nowMs);
        sendTestTimestamps.set(adminEmail, recent);

        const store = deps.resolveStore(ctx.pluginDb);
        const settings = await loadWeeklyDigestSettings(deps.settingsOptions, ctx.ports);
        const nowIso = ctx.ports.clock.nowIso();
        const windowStart = new Date(nowMs - 7 * 86_400_000).toISOString();
        const { rendered } = await compileLiveDigest(
          deps.compilerDeps,
          ctx.ports,
          ctx.siteConfig,
          ctx.mode ?? 'private',
          store,
          {
            windowStart,
            windowEnd: nowIso,
            triggerKind: 'manual',
            settings,
          }
        );

        if (settings.deliveryProvider === 'resend') {
          if (!settings.resendApiKey) {
            return jsonResp(
              { error: { code: 'MISCONFIGURED_PROVIDER', message: 'Resend API key missing' } },
              400
            );
          }
          const outcomes = await sendResendEmailBatch({
            apiKey: settings.resendApiKey,
            runId: `test_${nowMs}`,
            chunkIndex: 0,
            items: [
              {
                to: adminEmail,
                from: settings.fromEmail,
                fromName: settings.fromName,
                ...(settings.replyToEmail ? { replyTo: settings.replyToEmail } : {}),
                subject: `[Test] ${rendered.subject}`,
                html: rendered.html,
                text: rendered.text,
              },
            ],
            ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
            ...(deps.sleepImpl ? { sleepImpl: deps.sleepImpl } : {}),
          });
          return jsonResp({ ok: outcomes[0]?.ok ?? false, to: adminEmail, outcome: outcomes[0] });
        }

        if (!ctx.ports.emailSender.sendEmail) {
          return jsonResp(
            { error: { code: 'MISCONFIGURED_PROVIDER', message: 'EmailSender unavailable' } },
            400
          );
        }
        const res = await ctx.ports.emailSender.sendEmail({
          to: adminEmail,
          from: settings.fromEmail,
          fromName: settings.fromName,
          ...(settings.replyToEmail ? { replyTo: settings.replyToEmail } : {}),
          subject: `[Test] ${rendered.subject}`,
          html: rendered.html,
          text: rendered.text,
        });
        return jsonResp({ ok: true, to: adminEmail, messageId: res.messageId ?? null });
      },
    },
    {
      method: 'POST',
      pathPrefix: '/api/plugins/weekly-digest/send-now',
      minRole: 'admin',
      handle: async (ctx: KinloomServerPluginContext) => {
        const nowDate = ctx.ports.clock.now();
        const nowMs = nowDate.getTime();
        const nowIso = nowDate.toISOString();
        if (nowMs - lastManualSendMs < 10 * 60 * 1000) {
          return jsonResp(
            {
              error: {
                code: 'COOLDOWN_ACTIVE',
                message: 'Wait 10 minutes between manual sends',
              },
            },
            429
          );
        }

        let body: { force?: boolean; confirm_force?: boolean } = {};
        try {
          body = (await ctx.request.json()) as { force?: boolean; confirm_force?: boolean };
        } catch {
          body = {};
        }
        if (body.force && !body.confirm_force) {
          return jsonResp(
            {
              error: {
                code: 'CONFIRM_FORCE_REQUIRED',
                message: 'confirm_force: true required when force: true',
              },
            },
            400
          );
        }

        const store = deps.resolveStore(ctx.pluginDb);
        const settings = await loadWeeklyDigestSettings(
          deps.settingsOptions,
          ctx.ports,
          ctx.derivePluginSigningKey
        );
        const siteOrigin = deps.siteOrigin;
        if (!isValidHttpsOrigin(siteOrigin)) {
          return jsonResp(
            {
              error: {
                code: 'MISCONFIGURED_SITE_ORIGIN',
                message: 'Public HTTPS SITE_ORIGIN required',
              },
            },
            400
          );
        }
        if (!settings.hmacPrimary) {
          return jsonResp(
            {
              error: {
                code: 'MISCONFIGURED_HMAC_SECRET',
                message: 'Unsubscribe signing key is not configured',
              },
            },
            503
          );
        }

        const existingActive = await store.getActiveRun();
        if (existingActive) {
          return jsonResp(
            {
              error: {
                code: 'DIGEST_RUN_IN_PROGRESS',
                message: 'A weekly digest run is already active',
              },
            },
            409
          );
        }

        const prevRun = await store.getLatestTerminalScheduledRun();
        const windowStart = prevRun?.window_end ?? new Date(nowMs - 7 * 86_400_000).toISOString();
        const triggerKind = body.force ? 'manual_force' : 'manual';
        const { digest, rendered } = await compileLiveDigest(
          deps.compilerDeps,
          ctx.ports,
          ctx.siteConfig,
          ctx.mode ?? 'private',
          store,
          {
            windowStart,
            windowEnd: nowIso,
            triggerKind,
            skipCompileWhenNoRevisions: true,
            settings,
          }
        );

        if (digest.isEmpty) {
          return jsonResp({ status: 'skipped_empty', recipient_count: 0 });
        }

        const recipients = await resolveActiveDigestRecipients(ctx.ports.repository, store);
        const runId = `run_manual_${nowMs}`;
        const weekKey = computeLocalIsoWeekKey(nowDate, settings.scheduleTimezone);
        const frozen: FrozenDigestSnapshot = {
          subject: rendered.subject,
          htmlTemplate: rendered.html,
          textTemplate: rendered.text,
          includedBatchIds: digest.includedBatchIds,
        };
        const newRun = buildDigestRunRow({
          kind: 'partial',
          runId,
          weekKey,
          triggerKind,
          triggeredBy: ctx.principal.kind === 'user' ? ctx.principal.email : 'admin',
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
        if (!created.created) {
          return jsonResp(
            {
              error: {
                code: 'DIGEST_RUN_IN_PROGRESS',
                message: 'A weekly digest run is already active',
              },
            },
            409
          );
        }

        lastManualSendMs = nowMs;
        const chunkRes = await processDigestRunChunk({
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
          leaseOwner: `manual-${nowMs}`,
          nowDate,
          ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
          ...(deps.sleepImpl ? { sleepImpl: deps.sleepImpl } : {}),
        });

        return jsonResp(
          {
            run_id: runId,
            status: chunkRes.status,
            sent_count: chunkRes.sentCount,
            failed_count: chunkRes.failedCount,
            recipient_count: recipients.length,
          },
          chunkRes.status === 'partial' ? 202 : 200
        );
      },
    },
    {
      method: 'GET',
      pathPrefix: '/api/plugins/weekly-digest/runs',
      minRole: 'admin',
      handle: async (ctx: KinloomServerPluginContext) => {
        const store = deps.resolveStore(ctx.pluginDb);
        const runs = await store.listRecentRuns(20);
        return jsonResp({ runs });
      },
    },
    {
      method: 'GET',
      pathPrefix: '/api/plugins/weekly-digest/diagnostics',
      minRole: 'admin',
      handle: async (ctx: KinloomServerPluginContext) => {
        const store = deps.resolveStore(ctx.pluginDb);
        const [settings, cronState, subscribers] = await Promise.all([
          loadWeeklyDigestSettings(deps.settingsOptions, ctx.ports),
          store.getCronState(),
          store.listSubscribers(),
        ]);
        const subscribedCount = subscribers.filter((s) => s.subscribed && !s.suppressed_at).length;
        const warnings: string[] = [];

        if (!isValidHttpsOrigin(deps.siteOrigin)) warnings.push('MISCONFIGURED_SITE_ORIGIN');
        if (!isValidBareEmailAddress(settings.fromEmail)) warnings.push('INVALID_FROM_EMAIL');
        if (settings.deliveryProvider === 'resend' && !settings.resendApiKey) {
          warnings.push('MISSING_RESEND_API_KEY');
        }
        if (settings.deliveryProvider === 'cloudflare_email' && subscribedCount > 1) {
          warnings.push('SEND_EMAIL_MULTI_RECIPIENT_WARNING');
        }
        if (
          cronState?.observed_interval_minutes !== null &&
          cronState?.observed_interval_minutes !== undefined &&
          cronState.observed_interval_minutes > 90
        ) {
          warnings.push('CRON_CADENCE_MISMATCH');
        }

        return jsonResp({
          enabled: settings.enabled,
          delivery_provider: settings.deliveryProvider,
          subscriber_count: subscribedCount,
          cron_status: cronState ? 'active' : 'awaiting_first_tick',
          cron_state: cronState,
          warnings,
        });
      },
    },
  ];
}
