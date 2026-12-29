import type { Clock, PluginSettingsStore } from '@kinloom/core';

export const DEFAULT_PLUGIN_SETTINGS_READ_CACHE_TTL_MS = 10_000;

const ALL_PLUGINS_KEY = '*';

// Synchronous integer invalidation epochs per store (never stores Promises, values, or secrets).
const storeInvalidationEpochs = new WeakMap<PluginSettingsStore, Map<string, number>>();
let globalInvalidationEpoch = 0;

export function readPluginSettingsCacheClockMs(clock?: Clock | undefined): number {
  if (clock) {
    if (typeof clock.now === 'function') {
      const ms = clock.now().getTime();
      if (Number.isFinite(ms)) {
        return ms;
      }
    }
    const parsed = Date.parse(clock.nowIso());
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return Date.now();
}

export function getPluginSettingsCacheEpoch(store: PluginSettingsStore, pluginId: string): number {
  const perStore = storeInvalidationEpochs.get(store);
  if (!perStore) {
    return globalInvalidationEpoch;
  }
  return globalInvalidationEpoch + (perStore.get(ALL_PLUGINS_KEY) ?? 0) + (perStore.get(pluginId) ?? 0);
}

export function invalidatePluginSettingsReadCache(
  store?: PluginSettingsStore | undefined,
  pluginId?: string | undefined
): void {
  if (!store) {
    globalInvalidationEpoch += 1;
    return;
  }
  let perStore = storeInvalidationEpochs.get(store);
  if (!perStore) {
    perStore = new Map<string, number>();
    storeInvalidationEpochs.set(store, perStore);
  }
  const key = pluginId ?? ALL_PLUGINS_KEY;
  perStore.set(key, (perStore.get(key) ?? 0) + 1);
}
