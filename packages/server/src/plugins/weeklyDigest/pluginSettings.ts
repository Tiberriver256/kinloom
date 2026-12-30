import type {
  KinloomServerPluginStatusContext,
  KinloomServerPorts,
  PluginSettingsSchema,
} from '@kinloom/core';
import type { DigestDeliveryProvider } from './deliveryEngine.js';
import { WEEKLY_DIGEST_PLUGIN_ID } from './migrations.js';

export interface WeeklyDigestSettingsOptions {
  readonly siteOrigin?: string | undefined;
  readonly resendApiKey?: string | undefined;
  readonly resendWebhookSecret?: string | undefined;
}

export interface WeeklyDigestSettings {
  readonly enabled: boolean;
  readonly scheduleTimezone: string;
  readonly scheduleDayLocal: string;
  readonly scheduleHourLocal: number;
  readonly deliveryProvider: DigestDeliveryProvider;
  readonly fromName: string;
  readonly fromEmail: string;
  readonly replyToEmail: string | null;
  readonly agentBatchPolicy: 'require_review' | 'include_all';
  readonly resendApiKey: string | null;
  readonly resendWebhookSecret: string | null;
  readonly hmacPrimary: string | null;
  readonly hmacPrev: string | null;
}

export const WEEKLY_DIGEST_SETTINGS_SCHEMA: PluginSettingsSchema = {
  title: 'Weekly Family Updates Email',
  description:
    'Send a calm, privacy-safe weekly email summarizing new people, stories, research, and corrections.',
  sections: [
    {
      id: 'delivery',
      title: 'Schedule & Delivery',
      fields: [
        { key: 'enabled', label: 'Enable Weekly Updates Email', type: 'boolean', defaultValue: false },
        {
          key: 'schedule_timezone',
          label: 'Schedule timezone (IANA)',
          type: 'string',
          defaultValue: 'America/New_York',
        },
        {
          key: 'schedule_day_local',
          label: 'Delivery day',
          type: 'select',
          defaultValue: 'sunday',
          options: [
            { value: 'sunday', label: 'Sunday' },
            { value: 'monday', label: 'Monday' },
            { value: 'tuesday', label: 'Tuesday' },
            { value: 'wednesday', label: 'Wednesday' },
            { value: 'thursday', label: 'Thursday' },
            { value: 'friday', label: 'Friday' },
            { value: 'saturday', label: 'Saturday' },
          ],
        },
        {
          key: 'schedule_hour_local',
          label: 'Delivery hour (0-23)',
          type: 'number',
          defaultValue: 9,
          min: 0,
          max: 23,
          step: 1,
        },
        {
          key: 'delivery_provider',
          label: 'Delivery provider',
          type: 'select',
          defaultValue: 'resend',
          options: [
            { value: 'resend', label: 'Resend' },
            { value: 'cloudflare_email', label: 'Cloudflare Email Sending' },
          ],
        },
        {
          key: 'resend_api_key',
          label: 'Resend API key (write-only fallback)',
          type: 'secret',
          helpText: 'Worker environment variables override values saved here.',
        },
        {
          key: 'resend_webhook_secret',
          label: 'Resend Svix webhook secret (write-only fallback)',
          type: 'secret',
          helpText: 'Worker environment variables override values saved here.',
        },
        {
          key: 'unsubscribe_hmac_secret',
          label: 'Unsubscribe HMAC secret',
          type: 'secret',
        },
        {
          key: 'unsubscribe_hmac_secret_prev',
          label: 'Previous unsubscribe HMAC secret (rotation)',
          type: 'secret',
        },
        {
          key: 'from_name',
          label: 'Sender display name',
          type: 'string',
          defaultValue: 'Family Archive Updates',
        },
        {
          key: 'from_email',
          label: 'Sender email address',
          type: 'string',
          defaultValue: 'updates@archive.example.org',
        },
        {
          key: 'reply_to_email',
          label: 'Reply-to email address',
          type: 'string',
          defaultValue: '',
        },
        {
          key: 'agent_batch_policy',
          label: 'AI research batch policy',
          type: 'select',
          defaultValue: 'require_review',
          options: [
            { value: 'require_review', label: 'Require steward review before digest' },
            { value: 'include_all', label: 'Include all agent batches automatically' },
          ],
        },
      ],
    },
  ],
};

export function isValidHttpsOrigin(origin: string | undefined): origin is string {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    return u.protocol === 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1';
  } catch {
    return false;
  }
}

export async function loadWeeklyDigestSettings(
  options: WeeklyDigestSettingsOptions,
  ports?: Pick<KinloomServerPorts, 'pluginSettingsStore'>,
  derivePluginSigningKey?: ((purpose?: string) => Promise<string>) | undefined
): Promise<WeeklyDigestSettings> {
  const settingsStore = ports?.pluginSettingsStore;
  const readSecret =
    settingsStore && typeof settingsStore.getSecretValue === 'function'
      ? (key: string) => settingsStore.getSecretValue?.(WEEKLY_DIGEST_PLUGIN_ID, key) ?? Promise.resolve(null)
      : null;

  const [stored, storedApiKey, storedWebhook, rawHmacPrimary, rawHmacPrev] = await Promise.all([
    settingsStore ? settingsStore.getSettings(WEEKLY_DIGEST_PLUGIN_ID) : Promise.resolve(null),
    !options.resendApiKey && readSecret ? readSecret('resend_api_key') : Promise.resolve(null),
    !options.resendWebhookSecret && readSecret ? readSecret('resend_webhook_secret') : Promise.resolve(null),
    readSecret ? readSecret('unsubscribe_hmac_secret') : Promise.resolve(null),
    readSecret ? readSecret('unsubscribe_hmac_secret_prev') : Promise.resolve(null),
  ]);
  const values = stored?.values ?? {};
  const enabled = values['enabled'] === true;
  const scheduleTimezone =
    typeof values['schedule_timezone'] === 'string' && values['schedule_timezone'].trim()
      ? values['schedule_timezone'].trim()
      : 'America/New_York';
  const scheduleDayLocal =
    typeof values['schedule_day_local'] === 'string' && values['schedule_day_local'].trim()
      ? values['schedule_day_local'].trim().toLowerCase()
      : 'sunday';
  const scheduleHourLocal =
    typeof values['schedule_hour_local'] === 'number' ? values['schedule_hour_local'] : 9;
  const deliveryProvider: DigestDeliveryProvider =
    values['delivery_provider'] === 'cloudflare_email' ? 'cloudflare_email' : 'resend';
  const fromName =
    typeof values['from_name'] === 'string' && values['from_name'].trim()
      ? values['from_name'].trim()
      : 'Family Archive Updates';
  const fromEmail =
    typeof values['from_email'] === 'string' && values['from_email'].trim()
      ? values['from_email'].trim()
      : 'updates@archive.example.org';
  const replyToEmail =
    typeof values['reply_to_email'] === 'string' && values['reply_to_email'].trim()
      ? values['reply_to_email'].trim()
      : null;
  const agentBatchPolicy: 'require_review' | 'include_all' =
    values['agent_batch_policy'] === 'include_all' ? 'include_all' : 'require_review';

  const secretApiKey = options.resendApiKey || storedApiKey || null;
  const secretWebhook = options.resendWebhookSecret || storedWebhook || null;
  const storedHmacPrimary = rawHmacPrimary || null;
  const derivedHmacPrimary =
    !storedHmacPrimary && typeof derivePluginSigningKey === 'function'
      ? (await derivePluginSigningKey('kinloom-weekly-digest-unsub-v1')) || null
      : null;
  const hmacPrimary = storedHmacPrimary || derivedHmacPrimary;
  const hmacPrev = rawHmacPrev || null;

  return {
    enabled,
    scheduleTimezone,
    scheduleDayLocal,
    scheduleHourLocal,
    deliveryProvider,
    fromName,
    fromEmail,
    replyToEmail,
    agentBatchPolicy,
    resendApiKey: secretApiKey,
    resendWebhookSecret: secretWebhook,
    hmacPrimary,
    hmacPrev,
  };
}

export async function getWeeklyDigestStatus(
  options: WeeklyDigestSettingsOptions,
  ctx?: KinloomServerPluginStatusContext
): Promise<{ readonly status: 'disabled' | 'degraded' | 'active'; readonly summary: string }> {
  const settings = await loadWeeklyDigestSettings(options, ctx?.ports);
  if (!settings.enabled) {
    return { status: 'disabled', summary: 'Weekly updates email is off.' };
  }
  if (!isValidHttpsOrigin(options.siteOrigin)) {
    return { status: 'degraded', summary: 'SITE_ORIGIN must be a valid public HTTPS URL.' };
  }
  if (settings.deliveryProvider === 'resend' && !settings.resendApiKey) {
    return { status: 'degraded', summary: 'Resend API key is not configured.' };
  }
  return { status: 'active', summary: `Active (${settings.deliveryProvider}).` };
}
