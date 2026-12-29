import type { KinloomSiteConfig } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import type { KinloomServerPlugin, KinloomServerPorts } from '../http/pluginLifecycle.js';
import { RecentErrorRingBuffer } from '../http/recentErrorBuffer.js';
import { createPronunciationPlugin } from '../plugins/pronunciationPlugin.js';
import { createWorkersObservabilityPlugin } from '../plugins/workersObservability.js';
import { invalidatePluginSettingsReadCache } from './pluginSettingsCache.js';
import { invalidatePronunciationSettingsCache, PRONUNCIATION_PLUGIN_ID } from './pronunciationRuntime.js';
import { SystemDiagnosticsService } from './systemDiagnosticsService.js';

const TEST_SITE_CONFIG: KinloomSiteConfig = {
  site: { title: 'Test Archive', baseUrl: 'https://archive.example' },
  privacy: {
    livingCutoffYears: 110,
    privateModeShowsBirthYear: true,
    privateModeShowsBirthDate: false,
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

function makePorts(overrides: Record<string, unknown> = {}): KinloomServerPorts {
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

  it('uses getActiveEntityCounts without calling loadActiveSnapshot, clamps living people, and handles empty archives', async () => {
    const loadActiveSnapshot = vi.fn();
    const getActiveEntityCounts = vi.fn().mockResolvedValue({
      head_revision_id: 14,
      person: 3,
      event: 4,
      place: 2,
      source: 5,
      media: 1,
      narrative: 2,
    });

    const service = new SystemDiagnosticsService({
      siteConfig: TEST_SITE_CONFIG,
      mode: 'private',
      ports: makePorts({
        repository: {
          adapterKind: 'd1',
          getActiveEntityCounts,
          loadActiveSnapshot,
          getLivingPersonIds: vi.fn().mockResolvedValue(new Set(['p1', 'p2'])),
        },
      }),
      plugins: [],
      recentErrors: new RecentErrorRingBuffer(5),
    });

    const report = await service.getReport();
    expect(getActiveEntityCounts).toHaveBeenCalledTimes(1);
    expect(loadActiveSnapshot).not.toHaveBeenCalled();
    expect(report.archive.head_revision_id).toBe(14);
    expect(report.archive.counts).toEqual({
      people_deceased: 1,
      people_living: 2,
      events: 4,
      places: 2,
      sources: 5,
      media: 1,
      narratives: 2,
    });
    expect(report.health_checks).toContainEqual(
      expect.objectContaining({
        name: 'repository',
        status: 'pass',
        detail: 'Head revision r14',
      })
    );

    // Concurrent write race: livingIds.size > counts.person must clamp people_living and never yield negative people_deceased.
    const clampedService = new SystemDiagnosticsService({
      siteConfig: TEST_SITE_CONFIG,
      mode: 'private',
      ports: makePorts({
        repository: {
          adapterKind: 'd1',
          getActiveEntityCounts: vi.fn().mockResolvedValue({
            head_revision_id: -1,
            person: 1,
            event: 0,
            place: 0,
            source: 0,
            media: 0,
            narrative: 0,
          }),
          loadActiveSnapshot,
          getLivingPersonIds: vi.fn().mockResolvedValue(new Set(['p1', 'p2', 'p3'])),
        },
      }),
      plugins: [],
      recentErrors: new RecentErrorRingBuffer(5),
    });
    const clampedReport = await clampedService.getReport();
    expect(loadActiveSnapshot).not.toHaveBeenCalled();
    expect(clampedReport.archive.head_revision_id).toBe(0);
    expect(clampedReport.archive.counts).toEqual({
      people_deceased: 0,
      people_living: 1,
      events: 0,
      places: 0,
      sources: 0,
      media: 0,
      narratives: 0,
    });

    // Empty archive returns zero for all 7 counters and head_revision_id: 0.
    const emptyService = new SystemDiagnosticsService({
      siteConfig: TEST_SITE_CONFIG,
      mode: 'public',
      ports: makePorts({
        repository: {
          adapterKind: 'd1',
          getActiveEntityCounts: vi.fn().mockResolvedValue({
            head_revision_id: 0,
            person: 0,
            event: 0,
            place: 0,
            source: 0,
            media: 0,
            narrative: 0,
          }),
          loadActiveSnapshot,
          getLivingPersonIds: vi.fn().mockResolvedValue(new Set()),
        },
      }),
      plugins: [],
      recentErrors: new RecentErrorRingBuffer(5),
    });
    const emptyReport = await emptyService.getReport();
    expect(loadActiveSnapshot).not.toHaveBeenCalled();
    expect(emptyReport.archive.head_revision_id).toBe(0);
    expect(emptyReport.archive.counts).toEqual({
      people_deceased: 0,
      people_living: 0,
      events: 0,
      places: 0,
      sources: 0,
      media: 0,
      narratives: 0,
    });
  });

  it('prefers metadata-only headCached when available and cancels unread ReadableStream bodies on getCached fallback', async () => {
    const getCachedSpy = vi.fn();
    const headCachedSpy = vi.fn().mockResolvedValue({
      status: 'hit',
      metadata: {
        revision_id: 42,
        etag: '"r42"',
        byteLength: 1024,
        generated_at: '2026-01-01T00:00:00.000Z',
      },
    });

    const headService = new SystemDiagnosticsService({
      siteConfig: TEST_SITE_CONFIG,
      mode: 'private',
      ports: makePorts({
        bundleCache: {
          adapterKind: 'r2',
          headCached: headCachedSpy,
          getCached: getCachedSpy,
        } as unknown as KinloomServerPorts['bundleCache'],
      }),
      plugins: [],
      recentErrors: new RecentErrorRingBuffer(5),
    });
    const headReport = await headService.getReport();
    expect(headCachedSpy).toHaveBeenCalledTimes(1);
    expect(getCachedSpy).not.toHaveBeenCalled();
    expect(headReport.archive.bundle_cache_status).toBe('hit');
    expect(headReport.health_checks).toContainEqual(
      expect.objectContaining({
        name: 'bundle_cache',
        status: 'pass',
        detail: 'Cached at r42',
      })
    );

    const cancelSpy = vi.fn().mockResolvedValue(undefined);
    const streamBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
      },
      cancel: cancelSpy,
    });
    const fallbackService = new SystemDiagnosticsService({
      siteConfig: TEST_SITE_CONFIG,
      mode: 'private',
      ports: makePorts({
        bundleCache: {
          adapterKind: 'r2',
          getCached: vi.fn().mockResolvedValue({
            status: 'hit',
            object: {
              etag: '"r19"',
              revision_id: 19,
              body: streamBody,
              byteLength: 3,
              generated_at: '2026-11-28T12:00:00Z',
            },
          }),
        } as unknown as KinloomServerPorts['bundleCache'],
      }),
      plugins: [],
      recentErrors: new RecentErrorRingBuffer(5),
    });
    const fallbackReport = await fallbackService.getReport();
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(fallbackReport.archive.bundle_cache_status).toBe('hit');
    expect(fallbackReport.health_checks).toContainEqual(
      expect.objectContaining({
        name: 'bundle_cache',
        status: 'pass',
        detail: 'Cached at r19',
      })
    );
  });

  it('deduplicates cold-start settings reads across plugin probes, reuses TTL cache on warm calls, and re-hydrates on invalidation or TTL expiry', async () => {
    const ports = createInMemoryServerPorts(TEST_SITE_CONFIG, { initialIso: '2026-11-28T12:00:00.000Z' });
    await ports.pluginSettingsStore.savePluginSettings({
      pluginId: PRONUNCIATION_PLUGIN_ID,
      values: { primary_backend: 'gemini', fallback_backend: 'none', phoneme_mode: 'ipa' },
      secretMutations: [{ key: 'gemini_api_key', action: 'set', value: 'synthetic-key-12345678' }],
      updatedBy: 'steward@example.org',
      updatedAt: ports.clock.nowIso(),
    });

    const getSettingsSpy = vi.spyOn(ports.pluginSettingsStore, 'getSettings');
    const getSecretMetaSpy = vi.spyOn(ports.pluginSettingsStore, 'getSecretMetadata');
    const pronPlugin = createPronunciationPlugin({ clock: ports.clock });
    const obsPlugin = createWorkersObservabilityPlugin({ clock: ports.clock, sink: () => undefined });

    const service = new SystemDiagnosticsService({
      siteConfig: TEST_SITE_CONFIG,
      mode: 'private',
      ports,
      plugins: [pronPlugin, obsPlugin],
      recentErrors: new RecentErrorRingBuffer(5),
    });

    // Cold call: exactly 1 getSettings for pronunciation, 1 for workersObservability, and 1 getSecretMetadata for pronunciation.
    const r1 = await service.getReport();
    expect(r1.runtime.adapters.pronunciation_generator).toBe('gemini-tts');
    expect(r1.plugins.map((p) => p.id)).toEqual([pronPlugin.id, obsPlugin.id]);
    expect(getSettingsSpy).toHaveBeenCalledTimes(2);
    expect(getSecretMetaSpy).toHaveBeenCalledTimes(1);

    // Warm calls within TTL perform 0 additional settings or secret metadata reads.
    for (let i = 0; i < 5; i += 1) {
      const rWarm = await service.getReport();
      expect(rWarm.runtime.adapters.pronunciation_generator).toBe('gemini-tts');
    }
    expect(getSettingsSpy).toHaveBeenCalledTimes(2);
    expect(getSecretMetaSpy).toHaveBeenCalledTimes(1);

    // Explicit invalidation forces immediate fresh read for updated secrets/settings.
    await ports.pluginSettingsStore.savePluginSettings({
      pluginId: PRONUNCIATION_PLUGIN_ID,
      values: { primary_backend: 'disabled', fallback_backend: 'none', phoneme_mode: 'ipa' },
      secretMutations: [],
      updatedBy: 'steward@example.org',
      updatedAt: ports.clock.nowIso(),
    });
    invalidatePluginSettingsReadCache(ports.pluginSettingsStore, PRONUNCIATION_PLUGIN_ID);
    invalidatePronunciationSettingsCache(ports.pluginSettingsStore);
    getSettingsSpy.mockClear();
    getSecretMetaSpy.mockClear();

    const rAfterSave = await service.getReport();
    expect(rAfterSave.runtime.adapters.pronunciation_generator).toBe('disabled');
    expect(rAfterSave.plugins[0]?.status).toBe('disabled');
    expect(getSettingsSpy).toHaveBeenCalledTimes(1);
    expect(getSecretMetaSpy).toHaveBeenCalledTimes(1);

    // Advancing clock past TTL expires both caches and triggers re-hydration.
    ports.clock.advanceMs(35_000);
    await service.getReport();
    expect(getSettingsSpy).toHaveBeenCalledTimes(3);
    expect(getSecretMetaSpy).toHaveBeenCalledTimes(2);
  });
});
