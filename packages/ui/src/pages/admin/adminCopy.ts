import type { HealthCheckStatus, PluginRuntimeStatus } from '@kinloom/core';
import type { WeeklyDigestCronStatus, WeeklyDigestDeliveryProvider } from '../../lib/weeklyDigestModel.js';

export type { WeeklyDigestCronStatus, WeeklyDigestDeliveryProvider };

const DIGEST_DELIVERY_PROVIDER_LABELS = new Map<string, string>(
  Object.entries({
    cloudflare_email: 'Cloudflare Email',
    resend: 'Resend',
  } satisfies Record<WeeklyDigestDeliveryProvider, string>)
);

const DIGEST_CRON_STATUS_LABELS = new Map<string, string>(
  Object.entries({
    active: 'Active',
    awaiting_first_tick: 'Waiting for first scheduled run',
  } satisfies Record<WeeklyDigestCronStatus, string>)
);

const PLUGIN_RUNTIME_STATUS_LABELS = new Map<string, string>(
  Object.entries({
    active: 'Active',
    disabled: 'Disabled',
    degraded: 'Needs attention',
  } satisfies Record<PluginRuntimeStatus, string>)
);

const HEALTH_CHECK_STATUS_LABELS = new Map<string, string>(
  Object.entries({
    pass: 'Healthy',
    warn: 'Warning',
    fail: 'Unavailable',
  } satisfies Record<HealthCheckStatus, string>)
);

function lookupAdminLabel(
  labels: ReadonlyMap<string, string>,
  value: string | null | undefined,
  fallback: string
): string {
  if (typeof value !== 'string') {
    return fallback;
  }
  return labels.get(value) ?? fallback;
}

export function formatDigestDeliveryProvider(
  provider: WeeklyDigestDeliveryProvider | (string & {}) | null | undefined
): string {
  return lookupAdminLabel(DIGEST_DELIVERY_PROVIDER_LABELS, provider, 'Unknown provider');
}

export function formatDigestCronStatus(
  status: WeeklyDigestCronStatus | (string & {}) | null | undefined
): string {
  return lookupAdminLabel(DIGEST_CRON_STATUS_LABELS, status, 'Unknown schedule');
}

export function formatPluginRuntimeStatus(
  status: PluginRuntimeStatus | (string & {}) | null | undefined
): string {
  return lookupAdminLabel(PLUGIN_RUNTIME_STATUS_LABELS, status, 'Unknown status');
}

export function formatHealthCheckStatus(
  status: HealthCheckStatus | (string & {}) | null | undefined
): string {
  return lookupAdminLabel(HEALTH_CHECK_STATUS_LABELS, status, 'Unknown status');
}

export const ADMIN_COPY = {
  pluginSettingsSubtitle:
    'Configure active archive extensions and external integrations. Saved API keys and secrets are hidden after entry and stay unchanged when you update other settings.',
  pluginSettingsUnsupported: 'Plugin settings are unavailable in this archive mode.',
  pluginSettingsEmpty: 'No installed plugins have configurable settings yet.',
  systemDiagnosticsUnsupported: 'System diagnostics are unavailable in this archive mode.',
  pluginSettingsUpdateUnsupported: 'Plugin settings cannot be updated in this archive mode.',
  siteUpdatesUnsupported: 'Site updates are not available in this archive mode.',
  siteRollbacksUnsupported: 'Site rollbacks are not available in this archive mode.',
} as const;
