import type { KinloomSiteConfig } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import type { KinloomServerPlugin, KinloomServerPorts } from '../http/pluginLifecycle.js';
import { RecentErrorRingBuffer } from '../http/recentErrorBuffer.js';
import { SystemDiagnosticsService } from './systemDiagnosticsService.js';

const TEST_SITE_CONFIG: KinloomSiteConfig = {
  site: { title: 'Test Archive', baseUrl: 'https://archive.example' },
  privacy: {
    livingCutoffYears: 110,
    privateModeShowsBirthYear: true,
    stripLivingPortraits: true,
    stripLivingResidenceSpans: true,
    markGedcomLivingConfidential: true,
  },
  wiki: {
    allowTalk: true,
    allowWatchlists: true,
    maxUploadBytes: 10 * 1024 * 1024,
  },
} as unknown as KinloomSiteConfig;

function makePorts(overrides: Partial<KinloomServerPorts> = {}): KinloomServerPorts {
  return {
    clock: { nowIso: () => '2026-11-28T12:00:00Z' },
    repository: {
      adapterKind: 'memory',
      loadActiveSnapshot: vi.fn().mockResolvedValue({
        head_revision_id: 7,
        entities: [
          { entity_type: 'person', entity_id: 'p-living' },
          { entity_type: 'person', entity_id: 'p-deceased' },
          { entity_type: 'event', entity_id: 'e1' },
          { entity_type: 'place', entity_id: 'pl1' },
          { entity_type: 'source', entity_id: 's1' },
          { entity_type: 'media', entity_id: 'm1' },
          { entity_type: 'narrative', entity_id: 'n1' },
        ],
      }),
      getLivingPersonIds: vi.fn().mockResolvedValue(new Set(['p-living'])),
    },
    bundleCache: {
      adapterKind: 'memory',
      getCached: vi.fn().mockResolvedValue({ status: 'hit', object: { revision_id: 7 } }),
    },
    mediaStore: {
      adapterKind: 'memory',
      head: vi.fn().mockResolvedValue(null),
    },
    emailSender: {
      adapterKind: 'noop',
    },
    ...overrides,
  } as unknown as KinloomServerPorts;
}

describe('SystemDiagnosticsService behavioral branch coverage', () => {
  it('collects full diagnostics across entity types, plugin hooks, observability flags, and healthy probes', async () => {
    const onPluginError = vi.fn(() => {
      throw new Error('reporter boom');
    });

    const plugins: KinloomServerPlugin[] = [
      {
        id: 'plugin-full',
        name: 'Full Plugin',
        version: ' 1.2.3 ',
        routes: [{ method: 'GET', path: '/api/plugins/full', handler: async () => new Response('ok') }],
        onRevisionCommitted: vi.fn(),
        onRequestStart: vi.fn(),
        onResponse: vi.fn(),
        onError: vi.fn(),
        onSecurityEvent: vi.fn(),
        documentContributions: {},
        settingsSchema: { fields: [] },
        getObservabilityFlags: async () => ({
          enabled: true,
          serverTiming: true,
          securityTelemetry: true,
          webAnalytics: true,
        }),
        getStatus: async () => ({ status: 'active', detail: 'Healthy' }),
      } as unknown as KinloomServerPlugin,
      {
        id: 'plugin-failing',
        name: 'Failing Plugin',
        getObservabilityFlags: async () => {
          throw new Error('obs failed');
        },
        getStatus: async () => {
          throw new Error('status failed');
        },
      } as unknown as KinloomServerPlugin,
    ];

    const service = new SystemDiagnosticsService({
      siteConfig: TEST_SITE_CONFIG,
      mode: 'private',
      ports: makePorts({
        authProvider: { id: 'google', configured: true } as unknown as KinloomServerPorts['authProvider'],
        pronunciationLexiconStore: {
          adapterKind: 'sqlite',
        } as unknown as KinloomServerPorts['pronunciationLexiconStore'],
        pluginSettingsStore: {
          getSettings: vi.fn().mockResolvedValue({}),
          getSecretMetadata: vi.fn().mockResolvedValue({ apiKey: { configured: true } }),
        } as unknown as KinloomServerPorts['pluginSettingsStore'],
      }),
      plugins,
      recentErrors: new RecentErrorRingBuffer(10),
      diagnosticsConfig: {
        platform: 'cloudflare-workers',
        workerVersion: '0.88.0',
        buildCommitSha: 'abcdef1234',
        buildTimestamp: '2026-11-28T00:00:00Z',
        workersCompatibilityDate: '2026-11-01',
        readOnlyDemo: true,
        getSchemaMigrationLevel: async () => '0024_init',
      },
      onPluginError,
    });

    const report = await service.getReport();
    expect(report.runtime.platform).toBe('cloudflare-workers');
    expect(report.runtime.node_version).toBeNull();
    expect(report.versions.build_commit_sha).toBe('abcdef1234');
    expect(report.versions.schema_migration_level).toBe('0024_init');
    expect(report.runtime.workers_compatibility_date).toBe('2026-11-01');
    expect(report.config.read_only_demo).toBe(true);
    expect(report.config.observability).toEqual({
      enabled: true,
      server_timing: true,
      security_telemetry: true,
      web_analytics: true,
    });
    expect(report.archive.counts).toEqual({
      people_deceased: 1,
      people_living: 1,
      events: 1,
      places: 1,
      sources: 1,
      media: 1,
      narratives: 1,
    });
    expect(report.plugins[0]?.hooks).toEqual([
      'onRevisionCommitted',
      'onRequestStart',
      'onResponse',
      'onError',
      'onSecurityEvent',
      'documentContributions',
      'settingsSchema',
    ]);
    expect(report.plugins[1]?.status).toBe('degraded');
    expect(report.plugins[1]?.version).toBe('unversioned');
    expect(onPluginError).toHaveBeenCalled();
  });

  it('handles probe failures, cache miss / not_modified, invalid commit/date formats, and secret metadata errors', async () => {
    const failingPorts = makePorts({
      repository: {
        loadActiveSnapshot: vi.fn().mockRejectedValue(new Error('db down')),
        getLivingPersonIds: vi.fn().mockRejectedValue(new Error('db down')),
      } as unknown as KinloomServerPorts['repository'],
      bundleCache: {
        getCached: vi.fn().mockRejectedValue(new Error('cache down')),
      } as unknown as KinloomServerPorts['bundleCache'],
      mediaStore: {
        head: vi.fn().mockRejectedValue(new Error('r2 down')),
      } as unknown as KinloomServerPorts['mediaStore'],
      pluginSettingsStore: {
        getSettings: vi.fn().mockResolvedValue({}),
        getSecretMetadata: vi.fn().mockRejectedValue(new Error('secrets unavailable')),
      } as unknown as KinloomServerPorts['pluginSettingsStore'],
    });

    const serviceFail = new SystemDiagnosticsService({
      siteConfig: TEST_SITE_CONFIG,
      mode: 'public',
      ports: failingPorts,
      plugins: [],
      recentErrors: new RecentErrorRingBuffer(5),
      diagnosticsConfig: {
        buildCommitSha: 'invalid sha with spaces!',
        workersCompatibilityDate: 'not-a-date',
        schemaMigrationLevel: 'fallback-migration',
        getSchemaMigrationLevel: async () => {
          throw new Error('migration probe failed');
        },
      },
    });

    const failReport = await serviceFail.getReport();
    expect(failReport.versions.build_commit_sha).toBeNull();
    expect(failReport.runtime.workers_compatibility_date).toBeNull();
    expect(failReport.versions.schema_migration_level).toBe('fallback-migration');
    expect(failReport.archive.bundle_cache_status).toBe('error');
    expect(failReport.health_checks.every((h) => h.status === 'fail')).toBe(true);

    // Cache not_modified and miss branches
    const notModService = new SystemDiagnosticsService({
      siteConfig: TEST_SITE_CONFIG,
      mode: 'public',
      ports: makePorts({
        bundleCache: {
          getCached: vi.fn().mockResolvedValue({ status: 'not_modified' }),
        } as unknown as KinloomServerPorts['bundleCache'],
      }),
      plugins: [],
      recentErrors: new RecentErrorRingBuffer(5),
    });
    const notModReport = await notModService.getReport();
    expect(notModReport.archive.bundle_cache_status).toBe('hit');

    const missService = new SystemDiagnosticsService({
      siteConfig: TEST_SITE_CONFIG,
      mode: 'public',
      ports: makePorts({
        bundleCache: {
          getCached: vi.fn().mockResolvedValue({ status: 'miss' }),
        } as unknown as KinloomServerPorts['bundleCache'],
      }),
      plugins: [],
      recentErrors: new RecentErrorRingBuffer(5),
    });
    const missReport = await missService.getReport();
    expect(missReport.archive.bundle_cache_status).toBe('miss');
  });
});
