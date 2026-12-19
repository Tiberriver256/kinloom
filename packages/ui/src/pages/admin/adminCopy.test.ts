import { describe, expect, it } from 'vitest';
import {
  ADMIN_COPY,
  formatDigestCronStatus,
  formatDigestDeliveryProvider,
  formatHealthCheckStatus,
  formatPluginRuntimeStatus,
} from './adminCopy.js';

describe('adminCopy plain-language formatters and notices', () => {
  it('formats weekly digest delivery providers and schedule statuses', () => {
    expect(formatDigestDeliveryProvider('cloudflare_email')).toBe('Cloudflare Email');
    expect(formatDigestDeliveryProvider('resend')).toBe('Resend');
    expect(formatDigestCronStatus('active')).toBe('Active');
    expect(formatDigestCronStatus('awaiting_first_tick')).toBe('Waiting for first scheduled run');
  });

  it('formats plugin runtime statuses and health check statuses', () => {
    expect(formatPluginRuntimeStatus('active')).toBe('Active');
    expect(formatPluginRuntimeStatus('disabled')).toBe('Disabled');
    expect(formatPluginRuntimeStatus('degraded')).toBe('Needs attention');

    expect(formatHealthCheckStatus('pass')).toBe('Healthy');
    expect(formatHealthCheckStatus('warn')).toBe('Warning');
    expect(formatHealthCheckStatus('fail')).toBe('Unavailable');
  });

  it('fails gracefully for unknown, null, undefined, or prototype-key status values', () => {
    expect(formatDigestDeliveryProvider('postmark')).toBe('Unknown provider');
    expect(formatDigestDeliveryProvider('toString')).toBe('Unknown provider');
    expect(formatDigestDeliveryProvider(null)).toBe('Unknown provider');
    expect(formatDigestDeliveryProvider(undefined)).toBe('Unknown provider');

    expect(formatDigestCronStatus('paused_by_operator')).toBe('Unknown schedule');
    expect(formatDigestCronStatus(null)).toBe('Unknown schedule');
    expect(formatDigestCronStatus(undefined)).toBe('Unknown schedule');

    expect(formatPluginRuntimeStatus('initializing')).toBe('Unknown status');
    expect(formatPluginRuntimeStatus('__proto__')).toBe('Unknown status');
    expect(formatPluginRuntimeStatus(null)).toBe('Unknown status');

    expect(formatHealthCheckStatus('timeout')).toBe('Unknown status');
    expect(formatHealthCheckStatus('constructor')).toBe('Unknown status');
    expect(formatHealthCheckStatus(undefined)).toBe('Unknown status');
  });

  it('excludes internal adapter jargon from steward-facing ADMIN_COPY notices', () => {
    const allCopy = Object.values(ADMIN_COPY).join(' ');
    expect(allCopy).not.toMatch(/active admin data source/i);
    expect(allCopy).not.toMatch(/\bendpoint\b/i);
    expect(allCopy).not.toMatch(/write-only values/i);
    expect(allCopy).not.toMatch(/registered server plugins/i);
  });
});
