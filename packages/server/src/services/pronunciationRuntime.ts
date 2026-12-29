import type {
  Clock,
  PluginSettingScalarValue,
  PluginSettingsStore,
  PronunciationAudioGenerator,
  PronunciationAudioResult,
  PronunciationEnvDefaults,
  PronunciationPhonemeMode,
} from '@kinloom/core';
import {
  Chirp3HdPronunciationAudioGenerator,
  DEFAULT_CHIRP3_HD_VOICE,
  DEFAULT_GEMINI_TTS_MODEL,
  DEFAULT_GEMINI_TTS_VOICE,
  GeminiPronunciationAudioGenerator,
  OpenAiSpeechPronunciationGenerator,
} from './pronunciationGenerators.js';

export const PRONUNCIATION_PLUGIN_ID = 'kinloom-pronunciation';
export const DEFAULT_PRONUNCIATION_SETTINGS_CACHE_TTL_MS = 30_000;

export type PronunciationTtsBackend = 'gemini' | 'chirp3-hd' | 'openai-speech' | 'disabled';
export type PronunciationFallbackBackend = 'none' | 'gemini' | 'chirp3-hd' | 'openai-speech';
type ActivePronunciationBackend = 'gemini' | 'chirp3-hd' | 'openai-speech';

export interface PronunciationPluginRuntimeConfig {
  readonly primaryBackend: PronunciationTtsBackend;
  readonly fallbackBackend: PronunciationFallbackBackend;
  readonly openAiBaseUrl: string;
  readonly defaultModel: string;
  readonly defaultVoice: string;
  readonly chirpVoice: string;
  readonly gcpProjectId: string;
  readonly phonemeMode: PronunciationPhonemeMode;
  readonly autoGenerateOnSave: boolean;
}

export const DEFAULT_PRONUNCIATION_RUNTIME_CONFIG: PronunciationPluginRuntimeConfig = {
  primaryBackend: 'gemini',
  fallbackBackend: 'none',
  openAiBaseUrl: '',
  defaultModel: DEFAULT_GEMINI_TTS_MODEL,
  defaultVoice: DEFAULT_GEMINI_TTS_VOICE,
  chirpVoice: DEFAULT_CHIRP3_HD_VOICE,
  gcpProjectId: '',
  phonemeMode: 'ipa',
  autoGenerateOnSave: true,
};

const VALID_PRIMARY_BACKENDS = new Set<PronunciationTtsBackend>([
  'gemini',
  'chirp3-hd',
  'openai-speech',
  'disabled',
]);
const VALID_FALLBACK_BACKENDS = new Set<PronunciationFallbackBackend>([
  'none',
  'gemini',
  'chirp3-hd',
  'openai-speech',
]);
const VALID_PHONEME_MODES = new Set<PronunciationPhonemeMode>(['ipa', 'arpabet', 'plain']);

interface CachedPronunciationSettings {
  readonly epoch: number;
  readonly values: Readonly<Record<string, PluginSettingScalarValue>> | null;
  readonly hasStoredSettings: boolean;
  readonly defaultConfig: PronunciationPluginRuntimeConfig;
  readonly hydratedWallMs: number;
  clock: Clock | null;
  hydratedClockMs: number | null;
}

// Synchronous non-secret settings snapshot cache per store (never stores Promises or secrets).
const pronunciationSettingsCache = new WeakMap<PluginSettingsStore, CachedPronunciationSettings>();
let pronunciationSettingsCacheEpoch = 0;

function readClockMs(clock: Clock): number | null {
  if (typeof clock.now === 'function') {
    const ms = clock.now().getTime();
    if (Number.isFinite(ms)) {
      return ms;
    }
  }
  const parsed = Date.parse(clock.nowIso());
  return Number.isFinite(parsed) ? parsed : null;
}

function isCacheEntryFresh(
  cached: CachedPronunciationSettings,
  callerClock: Clock | undefined,
  ttlMs: number
): boolean {
  if (cached.epoch !== pronunciationSettingsCacheEpoch) {
    return false;
  }
  if (callerClock) {
    const nowClockMs = readClockMs(callerClock);
    if (nowClockMs !== null) {
      if (cached.clock === callerClock && cached.hydratedClockMs !== null) {
        return nowClockMs >= cached.hydratedClockMs && nowClockMs - cached.hydratedClockMs < ttlMs;
      }
      if (cached.clock === null) {
        const nowWallMs = Date.now();
        if (nowWallMs >= cached.hydratedWallMs && nowWallMs - cached.hydratedWallMs < ttlMs) {
          // Bind this store's fresh entry to the caller's deterministic clock so subsequent advances expire cleanly.
          cached.clock = callerClock;
          cached.hydratedClockMs = nowClockMs;
          return true;
        }
        return false;
      }
    }
  } else if (cached.clock !== null && cached.hydratedClockMs !== null) {
    const nowClockMs = readClockMs(cached.clock);
    if (nowClockMs !== null) {
      return nowClockMs >= cached.hydratedClockMs && nowClockMs - cached.hydratedClockMs < ttlMs;
    }
  }
  const nowWallMs = Date.now();
  return nowWallMs >= cached.hydratedWallMs && nowWallMs - cached.hydratedWallMs < ttlMs;
}

export function invalidatePronunciationSettingsCache(pluginSettingsStore?: PluginSettingsStore): void {
  if (pluginSettingsStore) {
    pronunciationSettingsCache.delete(pluginSettingsStore);
    return;
  }
  pronunciationSettingsCacheEpoch += 1;
}

export function parsePronunciationRuntimeConfig(
  values: Readonly<Record<string, PluginSettingScalarValue>>,
  fallback: PronunciationPluginRuntimeConfig = DEFAULT_PRONUNCIATION_RUNTIME_CONFIG
): PronunciationPluginRuntimeConfig {
  const rawPrimary = values['primary_backend'];
  const rawFallback = values['fallback_backend'];
  const rawPhoneme = values['phoneme_mode'];
  return {
    primaryBackend:
      typeof rawPrimary === 'string' && VALID_PRIMARY_BACKENDS.has(rawPrimary as PronunciationTtsBackend)
        ? (rawPrimary as PronunciationTtsBackend)
        : fallback.primaryBackend,
    fallbackBackend:
      typeof rawFallback === 'string' &&
      VALID_FALLBACK_BACKENDS.has(rawFallback as PronunciationFallbackBackend)
        ? (rawFallback as PronunciationFallbackBackend)
        : fallback.fallbackBackend,
    openAiBaseUrl:
      typeof values['openai_base_url'] === 'string'
        ? values['openai_base_url'].trim()
        : fallback.openAiBaseUrl,
    defaultModel:
      typeof values['default_model'] === 'string' && values['default_model'].trim().length > 0
        ? values['default_model'].trim()
        : fallback.defaultModel,
    defaultVoice:
      typeof values['default_voice'] === 'string' && values['default_voice'].trim().length > 0
        ? values['default_voice'].trim()
        : fallback.defaultVoice,
    chirpVoice:
      typeof values['chirp_voice'] === 'string' && values['chirp_voice'].trim().length > 0
        ? values['chirp_voice'].trim()
        : fallback.chirpVoice,
    gcpProjectId:
      typeof values['gcp_project_id'] === 'string' ? values['gcp_project_id'].trim() : fallback.gcpProjectId,
    phonemeMode:
      typeof rawPhoneme === 'string' && VALID_PHONEME_MODES.has(rawPhoneme as PronunciationPhonemeMode)
        ? (rawPhoneme as PronunciationPhonemeMode)
        : fallback.phonemeMode,
    autoGenerateOnSave:
      typeof values['auto_generate_on_save'] === 'boolean'
        ? values['auto_generate_on_save']
        : fallback.autoGenerateOnSave,
  };
}

export function resolveActivePronunciationGeneratorLabel(params: {
  readonly config: PronunciationPluginRuntimeConfig;
  readonly configuredSecrets: Readonly<Record<string, boolean>>;
  readonly injectedGenerator?: PronunciationAudioGenerator | undefined;
  readonly envDefaults?: PronunciationEnvDefaults | undefined;
}): string {
  const { config, configuredSecrets, injectedGenerator, envDefaults } = params;
  if (config.primaryBackend === 'disabled') {
    return 'disabled';
  }

  const backends: ActivePronunciationBackend[] = [config.primaryBackend];
  if (config.fallbackBackend !== 'none' && config.fallbackBackend !== config.primaryBackend) {
    backends.push(config.fallbackBackend);
  }

  for (const backend of backends) {
    if (backend === 'gemini') {
      if (configuredSecrets['gemini_api_key'] || envDefaults?.geminiApiKey?.trim()) {
        return 'gemini-tts';
      }
      if (injectedGenerator) {
        return injectedGenerator.adapterKind ?? 'custom';
      }
    } else if (backend === 'chirp3-hd') {
      if (configuredSecrets['google_cloud_tts_api_key'] || envDefaults?.googleCloudTtsApiKey?.trim()) {
        return 'chirp3-hd';
      }
    } else if (backend === 'openai-speech') {
      if (config.openAiBaseUrl.trim().length > 0) {
        return 'openai-speech';
      }
    }
  }

  return injectedGenerator ? (injectedGenerator.adapterKind ?? 'custom') : 'none';
}

export function resolveConfiguredDefaultVoice(config: PronunciationPluginRuntimeConfig): string {
  return config.primaryBackend === 'chirp3-hd' ? config.chirpVoice : config.defaultVoice;
}

class LazyFallbackPronunciationGenerator implements PronunciationAudioGenerator {
  readonly adapterKind: string;
  private readonly primary: PronunciationAudioGenerator;
  private readonly resolveFallback: () => Promise<PronunciationAudioGenerator | null>;
  private readonly primaryDefaultVoice?: string | undefined;

  constructor(
    primary: PronunciationAudioGenerator,
    resolveFallback: () => Promise<PronunciationAudioGenerator | null>,
    primaryDefaultVoice?: string
  ) {
    this.primary = primary;
    this.resolveFallback = resolveFallback;
    this.primaryDefaultVoice = primaryDefaultVoice;
    this.adapterKind = primary.adapterKind ?? 'custom';
  }

  async generate(
    params: Parameters<PronunciationAudioGenerator['generate']>[0]
  ): Promise<PronunciationAudioResult> {
    try {
      return await this.primary.generate(params);
    } catch (primaryError) {
      const fallback = await this.resolveFallback();
      if (!fallback) {
        throw primaryError;
      }
      let fallbackParams = params;
      if (this.primaryDefaultVoice && params.voice === this.primaryDefaultVoice) {
        const { voice: _omittedVoice, ...rest } = params;
        fallbackParams = rest;
      }
      return fallback.generate(fallbackParams);
    }
  }
}

export type EffectivePronunciationRuntime =
  | {
      readonly kind: 'disabled';
      readonly config: PronunciationPluginRuntimeConfig;
      readonly hasStoredSettings: boolean;
      readonly activeGeneratorLabel: 'disabled';
    }
  | {
      readonly kind: 'unavailable';
      readonly config: PronunciationPluginRuntimeConfig;
      readonly hasStoredSettings: boolean;
      readonly activeGeneratorLabel: 'none';
    }
  | {
      readonly kind: 'ready';
      readonly config: PronunciationPluginRuntimeConfig;
      readonly hasStoredSettings: boolean;
      readonly generator: PronunciationAudioGenerator;
      readonly activeGeneratorLabel: string;
    };

export async function loadPersistedPronunciationConfig(
  pluginSettingsStore: PluginSettingsStore | undefined,
  fallback: PronunciationPluginRuntimeConfig = DEFAULT_PRONUNCIATION_RUNTIME_CONFIG,
  options?: {
    readonly clock?: Clock | undefined;
    readonly settingsCacheTtlMs?: number | undefined;
  }
): Promise<{
  readonly config: PronunciationPluginRuntimeConfig;
  readonly hasStoredSettings: boolean;
}> {
  if (!pluginSettingsStore) {
    return { config: fallback, hasStoredSettings: false };
  }

  const rawTtl = options?.settingsCacheTtlMs;
  const ttlMs =
    typeof rawTtl === 'number' && Number.isFinite(rawTtl)
      ? Math.max(0, rawTtl)
      : DEFAULT_PRONUNCIATION_SETTINGS_CACHE_TTL_MS;

  if (ttlMs > 0) {
    const cached = pronunciationSettingsCache.get(pluginSettingsStore);
    if (cached && isCacheEntryFresh(cached, options?.clock, ttlMs)) {
      if (!cached.hasStoredSettings || cached.values === null) {
        return { config: fallback, hasStoredSettings: false };
      }
      return {
        config:
          fallback === DEFAULT_PRONUNCIATION_RUNTIME_CONFIG
            ? cached.defaultConfig
            : parsePronunciationRuntimeConfig(cached.values, fallback),
        hasStoredSettings: true,
      };
    }
  }

  // Hydrate independently in the current request context; never share Promises across requests (Error 1101).
  try {
    const stored = await pluginSettingsStore.getSettings(PRONUNCIATION_PLUGIN_ID);
    const hydratedWallMs = ttlMs > 0 ? Date.now() : 0;
    const hydratedClockMs = ttlMs > 0 && options?.clock ? readClockMs(options.clock) : null;
    if (!stored) {
      if (ttlMs > 0) {
        pronunciationSettingsCache.set(pluginSettingsStore, {
          epoch: pronunciationSettingsCacheEpoch,
          values: null,
          hasStoredSettings: false,
          defaultConfig: DEFAULT_PRONUNCIATION_RUNTIME_CONFIG,
          hydratedWallMs,
          clock: options?.clock ?? null,
          hydratedClockMs,
        });
      }
      return { config: fallback, hasStoredSettings: false };
    }
    const defaultConfig = parsePronunciationRuntimeConfig(
      stored.values,
      DEFAULT_PRONUNCIATION_RUNTIME_CONFIG
    );
    if (ttlMs > 0) {
      pronunciationSettingsCache.set(pluginSettingsStore, {
        epoch: pronunciationSettingsCacheEpoch,
        values: stored.values,
        hasStoredSettings: true,
        defaultConfig,
        hydratedWallMs,
        clock: options?.clock ?? null,
        hydratedClockMs,
      });
    }
    return {
      config:
        fallback === DEFAULT_PRONUNCIATION_RUNTIME_CONFIG
          ? defaultConfig
          : parsePronunciationRuntimeConfig(stored.values, fallback),
      hasStoredSettings: true,
    };
  } catch {
    return { config: fallback, hasStoredSettings: false };
  }
}

async function fetchBackendSecret(
  pluginSettingsStore: PluginSettingsStore | undefined,
  secretKey: 'gemini_api_key' | 'google_cloud_tts_api_key' | 'openai_api_key'
): Promise<string | null> {
  if (!pluginSettingsStore || typeof pluginSettingsStore.getSecretValue !== 'function') {
    return null;
  }
  try {
    return await pluginSettingsStore.getSecretValue(PRONUNCIATION_PLUGIN_ID, secretKey);
  } catch {
    return null;
  }
}

export async function resolveEffectivePronunciationRuntime(params: {
  readonly pluginSettingsStore?: PluginSettingsStore | undefined;
  readonly injectedGenerator?: PronunciationAudioGenerator | undefined;
  readonly envDefaults?: PronunciationEnvDefaults | undefined;
  readonly fallbackConfig?: PronunciationPluginRuntimeConfig;
  readonly clock?: Clock | undefined;
  readonly settingsCacheTtlMs?: number | undefined;
}): Promise<EffectivePronunciationRuntime> {
  const { config, hasStoredSettings } = await loadPersistedPronunciationConfig(
    params.pluginSettingsStore,
    params.fallbackConfig,
    { clock: params.clock, settingsCacheTtlMs: params.settingsCacheTtlMs }
  );

  if (config.primaryBackend === 'disabled') {
    return {
      kind: 'disabled',
      config,
      hasStoredSettings,
      activeGeneratorLabel: 'disabled',
    };
  }

  const effectiveGeminiModel =
    hasStoredSettings && config.defaultModel.trim().length > 0
      ? config.defaultModel.trim()
      : params.envDefaults?.geminiModel?.trim() || config.defaultModel;
  const effectiveGcpProjectId = config.gcpProjectId.trim() || params.envDefaults?.gcpProjectId?.trim() || '';
  const effectiveChirpVoice =
    hasStoredSettings && config.chirpVoice.trim().length > 0
      ? config.chirpVoice.trim()
      : params.envDefaults?.chirpVoice?.trim() || config.chirpVoice;
  const fetchFn = params.envDefaults?.fetchImpl;

  async function buildForBackend(
    backend: ActivePronunciationBackend
  ): Promise<PronunciationAudioGenerator | null> {
    if (backend === 'gemini') {
      const storedGeminiKey = await fetchBackendSecret(params.pluginSettingsStore, 'gemini_api_key');
      const effectiveGeminiKey = storedGeminiKey?.trim() || params.envDefaults?.geminiApiKey?.trim() || '';
      if (effectiveGeminiKey) {
        return new GeminiPronunciationAudioGenerator({
          apiKey: effectiveGeminiKey,
          model: effectiveGeminiModel,
          defaultVoice: config.defaultVoice,
          fetchFn,
        });
      }
      if (params.injectedGenerator) {
        return params.injectedGenerator;
      }
      return null;
    }
    if (backend === 'chirp3-hd') {
      const storedCloudTtsKey = await fetchBackendSecret(
        params.pluginSettingsStore,
        'google_cloud_tts_api_key'
      );
      const effectiveCloudTtsKey =
        storedCloudTtsKey?.trim() || params.envDefaults?.googleCloudTtsApiKey?.trim() || '';
      if (effectiveCloudTtsKey) {
        return new Chirp3HdPronunciationAudioGenerator({
          apiKey: effectiveCloudTtsKey,
          gcpProjectId: effectiveGcpProjectId || undefined,
          defaultVoice: effectiveChirpVoice,
          fetchFn,
        });
      }
      return null;
    }
    if (config.openAiBaseUrl.trim().length > 0) {
      const storedOpenAiKey = await fetchBackendSecret(params.pluginSettingsStore, 'openai_api_key');
      return new OpenAiSpeechPronunciationGenerator({
        baseUrl: config.openAiBaseUrl,
        apiKey: storedOpenAiKey ?? undefined,
        model: config.defaultModel,
        defaultVoice: config.defaultVoice,
        fetchFn,
      });
    }
    return null;
  }

  const primaryGen = await buildForBackend(config.primaryBackend);
  const fallbackBackend =
    config.fallbackBackend !== 'none' && config.fallbackBackend !== config.primaryBackend
      ? config.fallbackBackend
      : null;

  if (primaryGen) {
    const generator = fallbackBackend
      ? new LazyFallbackPronunciationGenerator(
          primaryGen,
          () => buildForBackend(fallbackBackend),
          resolveConfiguredDefaultVoice(config)
        )
      : primaryGen;
    return {
      kind: 'ready',
      config,
      hasStoredSettings,
      generator,
      activeGeneratorLabel: primaryGen.adapterKind ?? 'custom',
    };
  }

  if (fallbackBackend) {
    const fallbackGen = await buildForBackend(fallbackBackend);
    if (fallbackGen) {
      return {
        kind: 'ready',
        config,
        hasStoredSettings,
        generator: fallbackGen,
        activeGeneratorLabel: fallbackGen.adapterKind ?? 'custom',
      };
    }
  }

  return {
    kind: 'unavailable',
    config,
    hasStoredSettings,
    activeGeneratorLabel: 'none',
  };
}
