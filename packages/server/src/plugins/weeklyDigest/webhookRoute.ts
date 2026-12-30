import type { KinloomServerPlugin, KinloomServerPluginContext, PluginDatabasePort } from '@kinloom/core';
import { jsonResp, UNSUB_SECURITY_HEADERS } from './httpHelpers.js';
import { loadWeeklyDigestSettings, type WeeklyDigestSettingsOptions } from './pluginSettings.js';
import { verifyResendWebhook } from './resendWebhook.js';
import type { WeeklyDigestStore } from './store.js';
import { sanitizeDigestError } from './unsubscribeToken.js';

export interface WeeklyDigestWebhookRouteDeps {
  readonly settingsOptions: WeeklyDigestSettingsOptions;
  readonly resolveStore: (pluginDb?: PluginDatabasePort) => WeeklyDigestStore;
}

export function createWeeklyDigestWebhookRoute(
  deps: WeeklyDigestWebhookRouteDeps
): NonNullable<KinloomServerPlugin['routes']>[number] {
  return {
    method: 'POST',
    pathPrefix: '/api/plugins/weekly-digest/webhooks/resend',
    minRole: 'public',
    csrfExempt: true,
    handle: async (ctx: KinloomServerPluginContext) => {
      const settings = await loadWeeklyDigestSettings(deps.settingsOptions, ctx.ports);
      if (!settings.enabled) {
        return jsonResp({ error: { code: 'NOT_FOUND', message: 'Not Found' } }, 404, {
          ...UNSUB_SECURITY_HEADERS,
        });
      }
      const rawBody = await ctx.request.text();
      const result = await verifyResendWebhook({
        secret: settings.resendWebhookSecret,
        rawBody,
        svixId: ctx.request.headers.get('svix-id'),
        svixTimestamp: ctx.request.headers.get('svix-timestamp'),
        svixSignature: ctx.request.headers.get('svix-signature'),
        nowUnixSeconds: Math.floor(ctx.ports.clock.now().getTime() / 1000),
      });
      if (!result.ok) {
        return jsonResp(
          { error: { code: result.code, message: sanitizeDigestError(result.code) } },
          result.status
        );
      }
      if (result.suppression) {
        const store = deps.resolveStore(ctx.pluginDb);
        for (const email of result.suppression.emails) {
          await store.suppressSubscriber(email, result.suppression.reason, ctx.ports.clock.nowIso());
        }
      }
      return jsonResp({ ok: true, suppressed: result.suppression?.emails.length ?? 0 });
    },
  };
}
