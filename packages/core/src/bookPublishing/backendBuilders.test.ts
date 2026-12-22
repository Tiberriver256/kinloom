import { describe, expect, it } from 'vitest';
import {
  buildBookBackendSetupReport,
  buildBookBackendTriggerFailure,
  buildBookBackendTriggerHttpFailure,
  buildErrorBookBackendHealthReport,
  buildLiveBookBackendHealthReport,
  buildLiveBookBackendScheduleState,
  buildUnconfiguredBookBackendHealthReport,
  deriveLiveBookBackendHealthStatus,
  evaluateBookBackendTriggerSkip,
  hasBookPluginVersionDrift,
  hasLiveBookContentHashDrift,
  LIVE_BOOK_BACKEND_CAPABILITIES,
} from './backendBuilders.js';
import type { BookBackendContext, BookBackendSetupCheck } from './contracts.js';

function makeCtx(overrides: Partial<BookBackendContext> = {}): BookBackendContext {
  return {
    siteOrigin: 'https://archive.example.com',
    currentContentHash: 'sha256:current',
    publishedContentHash: 'sha256:current',
    engineVersion: '2.3.4',
    publishedEngineVersion: '2.3.4',
    pluginVersion: '0.179.1',
    syncedPluginVersion: '0.179.1',
    lastBuildAt: '2026-12-08T06:00:00Z',
    lastBuildStatus: 'succeeded',
    nowIso: '2026-12-09T12:00:00Z',
    ...overrides,
  };
}

describe('bookPublishing lifecycle report builders', () => {
  it('exposes frozen live capabilities with all four live flags enabled', () => {
    expect(LIVE_BOOK_BACKEND_CAPABILITIES).toEqual({
      supportsLiveHealth: true,
      supportsSchedule: true,
      supportsManualTrigger: true,
      supportsDeploymentSync: true,
    });
    expect(Object.isFrozen(LIVE_BOOK_BACKEND_CAPABILITIES)).toBe(true);
  });

  it('evaluates live content hash drift and plugin version drift accurately', () => {
    expect(
      hasLiveBookContentHashDrift({
        currentContentHash: 'sha256:same',
        publishedContentHash: 'sha256:same',
      })
    ).toBe(false);
    expect(
      hasLiveBookContentHashDrift({
        currentContentHash: 'sha256:current',
        publishedContentHash: 'sha256:old',
      })
    ).toBe(true);
    expect(
      hasLiveBookContentHashDrift({
        currentContentHash: 'sha256:current',
        publishedContentHash: null,
      })
    ).toBe(true);

    expect(hasBookPluginVersionDrift('0.179.1', '0.179.1')).toBe(false);
    expect(hasBookPluginVersionDrift('0.178.0', '0.179.1')).toBe(true);
    expect(hasBookPluginVersionDrift(null, '0.179.1')).toBe(true);
  });

  it('derives all three live health statuses with unhealthy taking precedence over degraded', () => {
    expect(
      deriveLiveBookBackendHealthStatus({
        unhealthy: false,
        contentHashDrift: false,
        pluginVersionDrift: false,
      })
    ).toBe('healthy');
    expect(
      deriveLiveBookBackendHealthStatus({
        unhealthy: false,
        contentHashDrift: true,
        pluginVersionDrift: false,
      })
    ).toBe('degraded');
    expect(
      deriveLiveBookBackendHealthStatus({
        unhealthy: false,
        contentHashDrift: false,
        pluginVersionDrift: true,
      })
    ).toBe('degraded');
    expect(
      deriveLiveBookBackendHealthStatus({
        unhealthy: true,
        contentHashDrift: false,
        pluginVersionDrift: false,
      })
    ).toBe('unhealthy');
    expect(
      deriveLiveBookBackendHealthStatus({
        unhealthy: true,
        contentHashDrift: true,
        pluginVersionDrift: true,
      })
    ).toBe('unhealthy');
  });

  it('builds normal, unconfigured, and catch-error live health reports', () => {
    const ctx = makeCtx({ publishedContentHash: 'sha256:old' });
    const checks: BookBackendSetupCheck[] = [
      { id: 'check-1', label: 'Check One', status: 'pass', detail: 'All good.' },
    ];

    const normal = buildLiveBookBackendHealthReport(ctx, {
      backendId: 'kinloom-book-backend-github-actions',
      backendKind: 'github-actions',
      status: 'degraded',
      summary: 'Pending rebuild.',
      lastBuildAt: '2026-12-09T09:00:00Z',
      lastBuildStatus: 'running',
      lastBuildUrl: 'https://github.com/example-org/example-archive/actions/runs/42',
      contentHashDrift: true,
      pluginVersionDrift: true,
      deployedPluginVersion: '0.178.0',
      checks,
    });
    expect(normal).toEqual({
      backendId: 'kinloom-book-backend-github-actions',
      backendKind: 'github-actions',
      status: 'degraded',
      monitored: true,
      summary: 'Pending rebuild.',
      checkedAt: '2026-12-09T12:00:00Z',
      lastBuildAt: '2026-12-09T09:00:00Z',
      lastBuildStatus: 'running',
      lastBuildUrl: 'https://github.com/example-org/example-archive/actions/runs/42',
      contentHashDrift: true,
      pluginVersionDrift: true,
      deployedPluginVersion: '0.178.0',
      expectedPluginVersion: '0.179.1',
      checks,
    });

    const unconfigured = buildUnconfiguredBookBackendHealthReport(ctx, {
      backendId: 'kinloom-book-backend-cloudflare-container',
      backendKind: 'cloudflare-container',
      summary: 'Missing endpoint.',
      check: {
        id: 'container-binding',
        label: 'Cloudflare Container Endpoint',
        status: 'fail',
        detail: 'Configure endpoint.',
      },
    });
    expect(unconfigured).toEqual({
      backendId: 'kinloom-book-backend-cloudflare-container',
      backendKind: 'cloudflare-container',
      status: 'unconfigured',
      monitored: true,
      summary: 'Missing endpoint.',
      checkedAt: '2026-12-09T12:00:00Z',
      lastBuildAt: '2026-12-08T06:00:00Z',
      lastBuildStatus: 'succeeded',
      lastBuildUrl: null,
      contentHashDrift: true,
      pluginVersionDrift: false,
      deployedPluginVersion: null,
      expectedPluginVersion: '0.179.1',
      checks: [
        {
          id: 'container-binding',
          label: 'Cloudflare Container Endpoint',
          status: 'fail',
          detail: 'Configure endpoint.',
        },
      ],
    });

    const fromError = buildErrorBookBackendHealthReport(ctx, {
      backendId: 'kinloom-book-backend-cloudflare-container',
      backendKind: 'cloudflare-container',
      error: new Error('Container health probe returned HTTP 503.'),
      summaryPrefix: 'Cloudflare Container health check failed',
      checkId: 'container-health',
      checkLabel: 'Container Runtime Reachable',
    });
    expect(fromError).toEqual({
      backendId: 'kinloom-book-backend-cloudflare-container',
      backendKind: 'cloudflare-container',
      status: 'unhealthy',
      monitored: true,
      summary: 'Cloudflare Container health check failed: Container health probe returned HTTP 503.',
      checkedAt: '2026-12-09T12:00:00Z',
      lastBuildAt: '2026-12-08T06:00:00Z',
      lastBuildStatus: 'succeeded',
      lastBuildUrl: null,
      contentHashDrift: true,
      pluginVersionDrift: false,
      deployedPluginVersion: null,
      expectedPluginVersion: '0.179.1',
      checks: [
        {
          id: 'container-health',
          label: 'Container Runtime Reachable',
          status: 'fail',
          detail: 'Container health probe returned HTTP 503.',
        },
      ],
    });

    const fromNonError = buildErrorBookBackendHealthReport(makeCtx(), {
      backendId: 'kinloom-book-backend-github-actions',
      backendKind: 'github-actions',
      error: 'socket closed',
      summaryPrefix: 'GitHub Actions health probe failed',
      checkId: 'github-api',
      checkLabel: 'GitHub API Reachability',
    });
    expect(fromNonError.summary).toBe('GitHub Actions health probe failed: socket closed');
    expect(fromNonError.contentHashDrift).toBe(false);
    expect(fromNonError.checks[0]?.detail).toBe('socket closed');
  });

  it('builds trigger failure, HTTP failure, and skipped_unchanged guard results', () => {
    const ctx = makeCtx();

    expect(buildBookBackendTriggerFailure(ctx, 'Backend is not configured.')).toEqual({
      accepted: false,
      status: 'failed',
      runId: null,
      runUrl: null,
      message: 'Backend is not configured.',
      triggeredAt: '2026-12-09T12:00:00Z',
    });

    expect(buildBookBackendTriggerHttpFailure(ctx, 'GitHub Actions workflow_dispatch', 502)).toEqual({
      accepted: false,
      status: 'failed',
      runId: null,
      runUrl: null,
      message: 'GitHub Actions workflow_dispatch failed with HTTP 502.',
      triggeredAt: '2026-12-09T12:00:00Z',
    });

    expect(evaluateBookBackendTriggerSkip(ctx)).toEqual({
      accepted: false,
      status: 'skipped_unchanged',
      runId: null,
      runUrl: null,
      message: 'Books are already up to date with the current archive content hash.',
      triggeredAt: '2026-12-09T12:00:00Z',
    });

    expect(
      evaluateBookBackendTriggerSkip(ctx, {
        force: false,
        message: 'Custom skip message.',
      })
    ).toEqual({
      accepted: false,
      status: 'skipped_unchanged',
      runId: null,
      runUrl: null,
      message: 'Custom skip message.',
      triggeredAt: '2026-12-09T12:00:00Z',
    });

    expect(evaluateBookBackendTriggerSkip(ctx, { force: true })).toBeNull();
    expect(evaluateBookBackendTriggerSkip(makeCtx({ publishedContentHash: 'sha256:old' }))).toBeNull();
  });

  it('builds setup reports and computes readiness from check statuses', () => {
    const ctx = makeCtx();

    const readyWithWarn = buildBookBackendSetupReport(ctx, {
      backendId: 'kinloom-book-backend-cloudflare-container',
      backendKind: 'cloudflare-container',
      checks: [
        { id: 'endpoint', label: 'Endpoint', status: 'pass', detail: 'Configured.' },
        { id: 'auth', label: 'Auth', status: 'warn', detail: 'Optional warning.' },
      ],
      readySummary: 'Backend is ready.',
      notReadySummary: 'Backend needs attention.',
    });
    expect(readyWithWarn).toEqual({
      backendId: 'kinloom-book-backend-cloudflare-container',
      backendKind: 'cloudflare-container',
      ready: true,
      summary: 'Backend is ready.',
      checkedAt: '2026-12-09T12:00:00Z',
      checks: [
        { id: 'endpoint', label: 'Endpoint', status: 'pass', detail: 'Configured.' },
        { id: 'auth', label: 'Auth', status: 'warn', detail: 'Optional warning.' },
      ],
    });

    const notReady = buildBookBackendSetupReport(ctx, {
      backendId: 'kinloom-book-backend-github-actions',
      backendKind: 'github-actions',
      checks: [
        { id: 'repo', label: 'Repo', status: 'pass', detail: 'Set.' },
        { id: 'token', label: 'Token', status: 'fail', detail: 'Missing.' },
      ],
      readySummary: 'Backend is ready.',
      notReadySummary: 'Backend needs attention.',
    });
    expect(notReady.ready).toBe(false);
    expect(notReady.summary).toBe('Backend needs attention.');
  });

  it('builds enabled, paused, and unconfigured schedule states with UTC default timezone', () => {
    expect(
      buildLiveBookBackendScheduleState({
        enabled: false,
        cron: '0 6 * * *',
        description: 'Cloudflare Container backend is not configured yet.',
        lastRunAt: '2026-12-08T06:00:00Z',
        source: 'cloudflare-container',
      })
    ).toEqual({
      supported: true,
      enabled: false,
      cron: '0 6 * * *',
      timezone: 'UTC',
      description: 'Cloudflare Container backend is not configured yet.',
      lastRunAt: '2026-12-08T06:00:00Z',
      nextRunAt: null,
      source: 'cloudflare-container',
    });

    expect(
      buildLiveBookBackendScheduleState({
        enabled: true,
        cron: '15 4 * * 0',
        timezone: 'America/New_York',
        providerLabel: 'Cloudflare Container',
        lastRunAt: '2026-12-08T06:00:00Z',
        nextRunAt: '2026-12-13T04:15:00Z',
        source: 'cloudflare-container',
      })
    ).toEqual({
      supported: true,
      enabled: true,
      cron: '15 4 * * 0',
      timezone: 'America/New_York',
      description: 'Scheduled via Cloudflare Container (15 4 * * 0 America/New_York).',
      lastRunAt: '2026-12-08T06:00:00Z',
      nextRunAt: '2026-12-13T04:15:00Z',
      source: 'cloudflare-container',
    });

    expect(
      buildLiveBookBackendScheduleState({
        enabled: false,
        cron: '0 6 * * *',
        timezone: null,
        providerLabel: 'Cloudflare Container',
        lastRunAt: null,
        source: 'cloudflare-container',
      })
    ).toEqual({
      supported: true,
      enabled: false,
      cron: '0 6 * * *',
      timezone: 'UTC',
      description: 'Cloudflare Container schedule is paused.',
      lastRunAt: null,
      nextRunAt: null,
      source: 'cloudflare-container',
    });

    expect(
      buildLiveBookBackendScheduleState({
        enabled: false,
        cron: '0 6 * * *',
        providerLabel: 'GitHub Actions',
        pausedDescription: 'GitHub Actions schedule is paused (manual admin dispatch still works).',
        lastRunAt: '2026-12-08T06:00:00Z',
        source: '.github/workflows/kinloom-book-publish.yml',
      })
    ).toEqual({
      supported: true,
      enabled: false,
      cron: '0 6 * * *',
      timezone: 'UTC',
      description: 'GitHub Actions schedule is paused (manual admin dispatch still works).',
      lastRunAt: '2026-12-08T06:00:00Z',
      nextRunAt: null,
      source: '.github/workflows/kinloom-book-publish.yml',
    });

    expect(
      buildLiveBookBackendScheduleState({
        enabled: true,
        cron: null,
        lastRunAt: null,
        source: 'custom-scheduler',
      })
    ).toEqual({
      supported: true,
      enabled: true,
      cron: null,
      timezone: 'UTC',
      description: 'Scheduled via custom-scheduler (unscheduled UTC).',
      lastRunAt: null,
      nextRunAt: null,
      source: 'custom-scheduler',
    });

    expect(
      buildLiveBookBackendScheduleState({
        enabled: false,
        cron: null,
        lastRunAt: null,
        source: 'custom-scheduler',
      })
    ).toEqual({
      supported: true,
      enabled: false,
      cron: null,
      timezone: 'UTC',
      description: 'custom-scheduler schedule is paused.',
      lastRunAt: null,
      nextRunAt: null,
      source: 'custom-scheduler',
    });
  });
});
