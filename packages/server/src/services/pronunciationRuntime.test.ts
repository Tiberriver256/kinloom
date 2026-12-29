import { parseKinloomConfig } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import { createPronunciationPlugin } from '../plugins/pronunciationPlugin.js';
import {
  invalidatePronunciationSettingsCache,
  loadPersistedPronunciationConfig,
  PRONUNCIATION_PLUGIN_ID,
  resolveEffectivePronunciationRuntime,
} from './pronunciationRuntime.js';

function createObservedPorts() {
  const siteConfig = parseKinloomConfig({
    site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'PRON_RT_TEST' },
  });
  const ports = createInMemoryServerPorts(siteConfig, { initialIso: '2026-11-30T12:00:00.000Z' });
  const settingsCalls: string[] = [];
  const secretCalls: string[] = [];

  const origGetSettings = ports.pluginSettingsStore.getSettings.bind(ports.pluginSettingsStore);
  ports.pluginSettingsStore.getSettings = async (pluginId: string) => {
    settingsCalls.push(pluginId);
    return origGetSettings(pluginId);
  };
  const origGetSecret = ports.pluginSettingsStore.getSecretValue.bind(ports.pluginSettingsStore);
  ports.pluginSettingsStore.getSecretValue = async (pluginId: string, key: string) => {
    secretCalls.push(key);
    return origGetSecret(pluginId, key);
  };

  return { ports, settingsCalls, secretCalls };
}

describe('pronunciationRuntime provider-scoped secret reads and 30s TTL settings cache', () => {
  it('fetches only the active primary provider secret when fallback is none and skips all secrets when disabled', async () => {
    const { ports, settingsCalls, secretCalls } = createObservedPorts();
    await ports.pluginSettingsStore.savePluginSettings({
      pluginId: PRONUNCIATION_PLUGIN_ID,
      values: {
        primary_backend: 'gemini',
        fallback_backend: 'none',
        default_voice: 'Kore',
      },
      secretMutations: [
        { key: 'gemini_api_key', action: 'set', value: 'synthetic-gemini-key-1234' },
        { key: 'google_cloud_tts_api_key', action: 'set', value: 'synthetic-chirp-key-1234' },
        { key: 'openai_api_key', action: 'set', value: 'synthetic-openai-key-1234' },
      ],
      updatedBy: 'steward@example.org',
      updatedAt: ports.clock.nowIso(),
    });

    const rt1 = await resolveEffectivePronunciationRuntime({
      pluginSettingsStore: ports.pluginSettingsStore,
      clock: ports.clock,
    });
    expect(rt1.kind).toBe('ready');
    expect(rt1.activeGeneratorLabel).toBe('gemini-tts');
    expect(settingsCalls).toEqual([PRONUNCIATION_PLUGIN_ID]);
    expect(secretCalls).toEqual(['gemini_api_key']);

    // Second call within 30s TTL reuses cached settings and fetches only gemini_api_key (never caches secret).
    const rt2 = await resolveEffectivePronunciationRuntime({
      pluginSettingsStore: ports.pluginSettingsStore,
      clock: ports.clock,
    });
    expect(rt2.kind).toBe('ready');
    expect(settingsCalls).toHaveLength(1);
    expect(secretCalls).toEqual(['gemini_api_key', 'gemini_api_key']);

    // Disabled backend skips all secret reads.
    await ports.pluginSettingsStore.savePluginSettings({
      pluginId: PRONUNCIATION_PLUGIN_ID,
      values: { primary_backend: 'disabled', fallback_backend: 'none' },
      secretMutations: [],
      updatedBy: 'steward@example.org',
      updatedAt: ports.clock.nowIso(),
    });
    invalidatePronunciationSettingsCache(ports.pluginSettingsStore);
    secretCalls.length = 0;

    const disabledRt = await resolveEffectivePronunciationRuntime({
      pluginSettingsStore: ports.pluginSettingsStore,
      clock: ports.clock,
    });
    expect(disabledRt.kind).toBe('disabled');
    expect(secretCalls).toEqual([]);

    // OpenAI backend with blank URL skips openai_api_key secret read completely.
    await ports.pluginSettingsStore.savePluginSettings({
      pluginId: PRONUNCIATION_PLUGIN_ID,
      values: { primary_backend: 'openai-speech', fallback_backend: 'none', openai_base_url: '' },
      secretMutations: [],
      updatedBy: 'steward@example.org',
      updatedAt: ports.clock.nowIso(),
    });
    invalidatePronunciationSettingsCache(ports.pluginSettingsStore);
    secretCalls.length = 0;

    const unconfiguredOpenAi = await resolveEffectivePronunciationRuntime({
      pluginSettingsStore: ports.pluginSettingsStore,
      clock: ports.clock,
    });
    expect(unconfiguredOpenAi.kind).toBe('unavailable');
    expect(secretCalls).toEqual([]);
  });

  it('defers fallback provider secret fetch until primary generation actually fails', async () => {
    const { ports, secretCalls } = createObservedPorts();
    await ports.pluginSettingsStore.savePluginSettings({
      pluginId: PRONUNCIATION_PLUGIN_ID,
      values: {
        primary_backend: 'gemini',
        fallback_backend: 'chirp3-hd',
      },
      secretMutations: [
        { key: 'gemini_api_key', action: 'set', value: 'synthetic-gemini-key-5678' },
        { key: 'google_cloud_tts_api_key', action: 'set', value: 'synthetic-chirp-key-5678' },
      ],
      updatedBy: 'steward@example.org',
      updatedAt: ports.clock.nowIso(),
    });

    const pcmBytes = new Uint8Array([1, 2, 3, 4]);
    const b64 = Buffer.from(pcmBytes).toString('base64');
    let failGemini = false;
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('generativelanguage.googleapis.com')) {
        if (failGemini) {
          return new Response('rate limited', { status: 429 });
        }
        return new Response(
          JSON.stringify({
            candidates: [
              { content: { parts: [{ inlineData: { mimeType: 'audio/L16;rate=24000', data: b64 } }] } },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ audioContent: b64 }), { status: 200 });
    };

    const rt = await resolveEffectivePronunciationRuntime({
      pluginSettingsStore: ports.pluginSettingsStore,
      envDefaults: { fetchImpl },
      clock: ports.clock,
    });
    expect(rt.kind).toBe('ready');
    if (rt.kind !== 'ready') return;

    // Healthy primary call never touches google_cloud_tts_api_key.
    await rt.generator.generate({ text: 'Sidney Jones' });
    expect(secretCalls).toEqual(['gemini_api_key']);

    // Failing primary call lazily fetches google_cloud_tts_api_key and completes failover.
    failGemini = true;
    const failoverRes = await rt.generator.generate({ text: 'Sidney Jones' });
    expect(failoverRes.bytes.byteLength).toBeGreaterThan(0);
    expect(secretCalls).toEqual(['gemini_api_key', 'google_cloud_tts_api_key']);
  });

  it('reuses hydrated settings within 30s TTL across plugin getStatus and runtime, invalidates on onSettingsUpdated, and re-hydrates after TTL expiry', async () => {
    const { ports, settingsCalls } = createObservedPorts();
    await ports.pluginSettingsStore.savePluginSettings({
      pluginId: PRONUNCIATION_PLUGIN_ID,
      values: { primary_backend: 'gemini', phoneme_mode: 'ipa' },
      secretMutations: [],
      updatedBy: 'steward@example.org',
      updatedAt: ports.clock.nowIso(),
    });

    const plugin = createPronunciationPlugin({ clock: ports.clock });
    const first = await loadPersistedPronunciationConfig(ports.pluginSettingsStore, undefined, {
      clock: ports.clock,
    });
    expect(first.config.phonemeMode).toBe('ipa');
    expect(settingsCalls).toHaveLength(1);

    // Subsequent status & runtime calls within 30s reuse the cached snapshot (0 extra D1 reads).
    const status1 = await plugin.getStatus?.({ ports } as never);
    expect(status1?.detail).toContain('phoneme=ipa');
    await loadPersistedPronunciationConfig(ports.pluginSettingsStore);
    expect(settingsCalls).toHaveLength(1);

    // Synchronous invalidation via onSettingsUpdated forces fresh read on next lookup.
    await ports.pluginSettingsStore.savePluginSettings({
      pluginId: PRONUNCIATION_PLUGIN_ID,
      values: { primary_backend: 'gemini', phoneme_mode: 'plain' },
      secretMutations: [],
      updatedBy: 'steward@example.org',
      updatedAt: ports.clock.nowIso(),
    });
    plugin.onSettingsUpdated?.({
      values: { primary_backend: 'gemini', phoneme_mode: 'plain' },
      configuredSecrets: {},
    });

    const afterUpdate = await loadPersistedPronunciationConfig(ports.pluginSettingsStore, undefined, {
      clock: ports.clock,
    });
    expect(afterUpdate.config.phonemeMode).toBe('plain');
    expect(settingsCalls).toHaveLength(2);

    // Advancing clock beyond 30s expires TTL and triggers re-hydration.
    ports.clock.advanceMs(31_000);
    await loadPersistedPronunciationConfig(ports.pluginSettingsStore, undefined, {
      clock: ports.clock,
    });
    expect(settingsCalls).toHaveLength(3);
  });
});
