import type { PluginSettingsStore } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import type { KinloomServerPlugin } from '../http/pluginLifecycle.js';
import { createPronunciationPlugin } from '../plugins/pronunciationPlugin.js';
import { createWorkersObservabilityPlugin } from '../plugins/workersObservability.js';
import { createSyntheticSiteConfig } from '../testing/adapterContractSuite.js';
import { PluginSettingsService } from './pluginSettingsService.js';

describe('PluginSettingsService optimizations and strict validation parity', () => {
  it('skips getSecretMetadata for secret-free plugins and deduplicates per-request store reads across plugin status hooks', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig, { initialIso: '2026-11-27T12:00:00.000Z' });
    const getSettingsSpy = vi.fn((pluginId: string) => ports.pluginSettingsStore.getSettings(pluginId));
    const getSecretMetadataSpy = vi.fn((pluginId: string) =>
      ports.pluginSettingsStore.getSecretMetadata(pluginId)
    );

    const instrumentedStore: PluginSettingsStore = {
      adapterKind: ports.pluginSettingsStore.adapterKind,
      getSettings: getSettingsSpy,
      savePluginSettings: (input) => ports.pluginSettingsStore.savePluginSettings(input),
      getSecretMetadata: getSecretMetadataSpy,
    };
    const scopedPorts = {
      ...ports,
      pluginSettingsStore: instrumentedStore,
    };

    const obsPlugin = createWorkersObservabilityPlugin({ clock: ports.clock, sink: () => undefined });
    const pronPlugin = createPronunciationPlugin();
    const service = new PluginSettingsService({
      siteConfig,
      mode: 'private',
      ports: scopedPorts,
      plugins: [obsPlugin, pronPlugin],
      store: instrumentedStore,
    });

    const snapshots = await service.listPluginSettings();
    expect(snapshots).toHaveLength(2);
    // Exactly 1 getSettings per plugin (zero duplicate reads from workersObservability.getStatus / pronunciationPlugin.getStatus)
    expect(getSettingsSpy).toHaveBeenCalledTimes(2);
    // Only pronunciationPlugin has secret fields; workersObservability skips getSecretMetadata entirely.
    expect(getSecretMetadataSpy).toHaveBeenCalledTimes(1);
    expect(getSecretMetadataSpy).toHaveBeenCalledWith(pronPlugin.id);

    // Mutating returned snapshot values must not corrupt cached constructor defaults.
    const firstObs = snapshots[0];
    if (!firstObs) {
      throw new Error('Expected workers observability snapshot');
    }
    (firstObs.values as Record<string, unknown>)['emit_server_timing'] = false;

    const secondSnapshots = await service.listPluginSettings();
    expect(secondSnapshots[0]?.values['emit_server_timing']).toBe(true);
    // Repeated listPluginSettings within TTL reuses cached settings/secretMetadata with 0 extra reads.
    expect(getSettingsSpy).toHaveBeenCalledTimes(2);
    expect(getSecretMetadataSpy).toHaveBeenCalledTimes(1);

    // Writing via updatePluginSettings immediately refreshes cached state with 100% freshness.
    await service.updatePluginSettings({
      pluginId: obsPlugin.id,
      rawPayload: {
        values: {
          emit_server_timing: false,
          include_request_id_header: true,
          log_level_threshold: 'warn',
        },
      },
      updatedBy: 'steward@example.org',
    });
    const afterUpdateSnapshots = await service.listPluginSettings();
    expect(afterUpdateSnapshots[0]?.values['emit_server_timing']).toBe(false);
    expect(afterUpdateSnapshots[0]?.values['log_level_threshold']).toBe('warn');

    // Advancing clock past TTL expires cache and re-hydrates from store.
    const readsBeforeExpiry = getSettingsSpy.mock.calls.length;
    ports.clock.advanceMs(15_000);
    await service.listPluginSettings();
    expect(getSettingsSpy.mock.calls.length).toBe(readsBeforeExpiry + 2);
  });

  it('rejects corrupt untrusted stored values via strict Zod fallback validation', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig, { initialIso: '2026-11-27T12:00:00.000Z' });
    const testPlugin: KinloomServerPlugin = {
      id: 'corrupt-store-check',
      name: 'Corrupt Store Check',
      version: '1.0.0',
      status: 'active',
      settingsSchema: {
        sections: [
          {
            id: 'general',
            title: 'General',
            fields: [
              { key: 'limit', label: 'Limit', type: 'number', defaultValue: 10 },
              { key: 'api_key', label: 'API Key', type: 'secret' },
            ],
          },
        ],
      },
    };

    const corruptValueStore: PluginSettingsStore = {
      getSettings: async () => ({
        plugin_id: testPlugin.id,
        values: { limit: Number.NaN },
        updated_at: '2026-11-27T12:00:00.000Z',
        updated_by: 'steward@example.org',
      }),
      getSecretMetadata: async () => ({}),
      savePluginSettings: async () => {
        throw new Error('unused');
      },
    };

    const svcCorruptNumber = new PluginSettingsService({
      siteConfig,
      mode: 'private',
      ports: { ...ports, pluginSettingsStore: corruptValueStore },
      plugins: [testPlugin],
      store: corruptValueStore,
    });
    await expect(svcCorruptNumber.listPluginSettings()).rejects.toThrow();

    const emptyTimestampStore: PluginSettingsStore = {
      getSettings: async () => ({
        plugin_id: testPlugin.id,
        values: { limit: 10 },
        updated_at: '',
        updated_by: 'steward@example.org',
      }),
      getSecretMetadata: async () => ({}),
      savePluginSettings: async () => {
        throw new Error('unused');
      },
    };

    const svcEmptyTimestamp = new PluginSettingsService({
      siteConfig,
      mode: 'private',
      ports: { ...ports, pluginSettingsStore: emptyTimestampStore },
      plugins: [testPlugin],
      store: emptyTimestampStore,
    });
    await expect(svcEmptyTimestamp.listPluginSettings()).rejects.toThrow();
  });
});
