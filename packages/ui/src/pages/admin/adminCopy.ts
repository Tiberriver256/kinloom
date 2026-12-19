import type { HealthCheckStatus, PluginRuntimeStatus } from '@kinloom/core';

export type WeeklyDigestDeliveryProvider = 'resend' | 'cloudflare_email';
export type WeeklyDigestCronStatus = 'active' | 'awaiting_first_tick';

const DIGEST_DELIVERY_PROVIDER_LABELS: Readonly<Record<WeeklyDigestDeliveryProvider, string>> = {
  cloudflare_email: 'Cloudflare Email',
  resend: 'Resend',
};

const DIGEST_CRON_STATUS_LABELS: Readonly<Record<WeeklyDigestCronStatus, string>> = {
  active: 'Active',
  awaiting_first_tick: 'Waiting for first scheduled run',
};

const PLUGIN_RUNTIME_STATUS_LABELS: Readonly<Record<PluginRuntimeStatus, string>> = {
  active: 'Active',
  disabled: 'Disabled',
  degraded: 'Needs attention',
};

const HEALTH_CHECK_STATUS_LABELS: Readonly<Record<HealthCheckStatus, string>> = {
  pass: 'Healthy',
  warn: 'Warning',
  fail: 'Unavailable',
};

export function formatDigestDeliveryProvider(provider: WeeklyDigestDeliveryProvider): string {
  return DIGEST_DELIVERY_PROVIDER_LABELS[provider];
}

export function formatDigestCronStatus(status: WeeklyDigestCronStatus): string {
  return DIGEST_CRON_STATUS_LABELS[status];
}

export function formatPluginRuntimeStatus(status: PluginRuntimeStatus): string {
  return PLUGIN_RUNTIME_STATUS_LABELS[status];
}

export function formatHealthCheckStatus(status: HealthCheckStatus): string {
  return HEALTH_CHECK_STATUS_LABELS[status];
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
