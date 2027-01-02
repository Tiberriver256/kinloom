import {
  extractPluginSettingsDefaults,
  isSecretPluginSettingField,
  iteratePluginSettingFields,
  type KinloomSiteConfig,
  type PluginRuntimeStatus,
  PluginRuntimeStatusSchema,
  type PluginSecretFieldState,
  type PluginSettingScalarValue,
  type PluginSettingsSchema,
  type PluginSettingsSnapshot,
  PluginSettingsSnapshotSchema,
  type PluginSettingsStore,
  PluginSettingsUpdateRequestSchema,
  type SerializablePluginSettings,
  type StoredPluginSecretMetadata,
  type StoredPluginSettingsRecord,
  validatePluginSettingsSchemaDefinition,
  validatePluginSettingsUpdate,
} from '@kinloom/core';
import { KinloomHttpError } from '../errors.js';
import type { KinloomServerPlugin, KinloomServerPorts } from '../http/pluginLifecycle.js';
import { sanitizeDiagnosticDetail } from '../http/redaction.js';
import {
  DEFAULT_PLUGIN_SETTINGS_READ_CACHE_TTL_MS,
  getPluginSettingsCacheEpoch,
  invalidatePluginSettingsReadCache,
  readPluginSettingsCacheClockMs,
} from './pluginSettingsCache.js';
import { invalidatePronunciationSettingsCache, PRONUNCIATION_PLUGIN_ID } from './pronunciationRuntime.js';

export interface PluginSettingsServiceDeps {
  readonly siteConfig: KinloomSiteConfig;
  readonly mode: 'private' | 'public';
  readonly ports: KinloomServerPorts;
  readonly plugins: readonly KinloomServerPlugin[];
  readonly store?: PluginSettingsStore | undefined;
  readonly settingsCacheTtlMs?: number | undefined;
  readonly onPluginError?: ((pluginId: string, error: unknown) => void) | undefined;
}

interface CachedPluginEntryState {
  readonly store: PluginSettingsStore;
  readonly epoch: number;
  readonly settings: StoredPluginSettingsRecord | null;
  readonly secretMetadata: Readonly<Record<string, StoredPluginSecretMetadata>>;
  readonly hasLoadedSecretMetadata: boolean;
  readonly hydratedClockMs: number;
}

interface CompiledConfigurablePlugin {
  readonly plugin: KinloomServerPlugin;
  readonly schema: PluginSettingsSchema;
  readonly serializedSchema: SerializablePluginSettings;
  readonly defaultValues: Readonly<Record<string, PluginSettingScalarValue>>;
  readonly defaultReadonlyValues: Readonly<Record<string, PluginSettingScalarValue>>;
  readonly editableKeys: readonly string[];
  readonly readonlyKeys: readonly string[];
  readonly secretKeys: readonly string[];
  readonly preserveKeys: readonly string[];
  readonly version: string;
  readonly defaultStatus: PluginRuntimeStatus | null;
  readonly staticFieldsValid: boolean;
}

const EMPTY_SECRET_METADATA: Readonly<Record<string, StoredPluginSecretMetadata>> = Object.freeze({});
const EMPTY_VALUES: Readonly<Record<string, PluginSettingScalarValue>> = Object.freeze({});

function isValidPluginSettingScalar(value: unknown): value is PluginSettingScalarValue {
  return (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    value === null ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function isValidNonEmptyNullableString(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && value.length > 0);
}

function sanitizeReadonlyValue(value: PluginSettingScalarValue | undefined): PluginSettingScalarValue {
  if (typeof value === 'string') {
    return sanitizeDiagnosticDetail(value, 240) ?? '';
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
    return value;
  }
  return null;
}

function allScalarValuesValid(record: Readonly<Record<string, unknown>>): boolean {
  for (const value of Object.values(record)) {
    if (!isValidPluginSettingScalar(value)) {
      return false;
    }
  }
  return true;
}

const compiledConfigurablePluginCache = new WeakMap<KinloomServerPlugin, CompiledConfigurablePlugin>();
const sharedPluginSettingsReadCaches = new WeakMap<
  PluginSettingsStore,
  Map<string, CachedPluginEntryState>
>();

export class PluginSettingsService {
  private readonly configurablePlugins: readonly CompiledConfigurablePlugin[];
  private readonly configurableById: ReadonlyMap<string, CompiledConfigurablePlugin>;
  private readonly settingsCacheTtlMs: number;
  private readonly readCache: Map<string, CachedPluginEntryState>;

  constructor(private readonly deps: PluginSettingsServiceDeps) {
    const rawTtl = deps.settingsCacheTtlMs;
    this.settingsCacheTtlMs =
      typeof rawTtl === 'number' && Number.isFinite(rawTtl)
        ? Math.max(0, rawTtl)
        : DEFAULT_PLUGIN_SETTINGS_READ_CACHE_TTL_MS;
    if (deps.store) {
      let shared = sharedPluginSettingsReadCaches.get(deps.store);
      if (!shared) {
        shared = new Map<string, CachedPluginEntryState>();
        sharedPluginSettingsReadCaches.set(deps.store, shared);
      }
      this.readCache = shared;
    } else {
      this.readCache = new Map<string, CachedPluginEntryState>();
    }
    const compiled: CompiledConfigurablePlugin[] = [];
    const byId = new Map<string, CompiledConfigurablePlugin>();

    for (const plugin of deps.plugins) {
      if (!plugin.settingsSchema) {
        continue;
      }
      const cachedCompiled = compiledConfigurablePluginCache.get(plugin);
      if (cachedCompiled && cachedCompiled.schema === plugin.settingsSchema) {
        compiled.push(cachedCompiled);
        byId.set(plugin.id, cachedCompiled);
        continue;
      }
      const serializedSchema = validatePluginSettingsSchemaDefinition(plugin.settingsSchema, plugin.id);
      const {
        values: defaultValues,
        readonlyValues: defaultReadonlyValues,
        secretKeys,
      } = extractPluginSettingsDefaults(plugin.settingsSchema);

      const editableKeys: string[] = [];
      for (const field of iteratePluginSettingFields(plugin.settingsSchema)) {
        if (field.type !== 'readonly' && !isSecretPluginSettingField(field)) {
          editableKeys.push(field.key);
        }
      }

      const readonlyKeys = Object.keys(defaultReadonlyValues);
      const preserveKeys = plugin.settingsSchema.preserveKeys ? [...plugin.settingsSchema.preserveKeys] : [];
      const version = plugin.version?.trim() ? plugin.version.trim() : 'unversioned';
      const parsedDefaultStatus = PluginRuntimeStatusSchema.safeParse(plugin.status ?? 'active');
      const staticFieldsValid =
        plugin.id.length > 0 &&
        plugin.name.length > 0 &&
        version.length > 0 &&
        parsedDefaultStatus.success &&
        allScalarValuesValid(defaultValues) &&
        allScalarValuesValid(defaultReadonlyValues);

      const entry: CompiledConfigurablePlugin = {
        plugin,
        schema: plugin.settingsSchema,
        serializedSchema,
        defaultValues,
        defaultReadonlyValues,
        editableKeys,
        readonlyKeys,
        secretKeys,
        preserveKeys,
        version,
        defaultStatus: parsedDefaultStatus.success ? parsedDefaultStatus.data : null,
        staticFieldsValid,
      };
      compiledConfigurablePluginCache.set(plugin, entry);
      compiled.push(entry);
      byId.set(plugin.id, entry);
    }

    this.configurablePlugins = compiled;
    this.configurableById = byId;
  }

  async listPluginSettings(): Promise<readonly PluginSettingsSnapshot[]> {
    return Promise.all(this.configurablePlugins.map((entry) => this.buildSnapshot(entry)));
  }

  async updatePluginSettings(params: {
    readonly pluginId: string;
    readonly rawPayload: unknown;
    readonly updatedBy: string;
  }): Promise<PluginSettingsSnapshot> {
    const entry = this.configurableById.get(params.pluginId);
    if (!entry) {
      throw new KinloomHttpError(
        400,
        'UNKNOWN_PLUGIN',
        `Plugin '${params.pluginId}' is not registered or does not declare a settings schema.`
      );
    }

    if (!this.deps.store) {
      throw new KinloomHttpError(
        503,
        'PLUGIN_SETTINGS_STORE_UNAVAILABLE',
        'Plugin settings persistence is not configured on this server.'
      );
    }

    const parsedBody = PluginSettingsUpdateRequestSchema.safeParse(params.rawPayload);
    if (!parsedBody.success) {
      throw new KinloomHttpError(
        400,
        'VALIDATION_ERROR',
        parsedBody.error.issues[0]?.message ?? 'Invalid plugin settings request payload.',
        {
          issues: parsedBody.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        }
      );
    }

    const [storedSettings, storedSecretMetadata] =
      entry.secretKeys.length > 0
        ? await Promise.all([
            this.deps.store.getSettings(entry.plugin.id),
            this.deps.store.getSecretMetadata(entry.plugin.id),
          ])
        : [await this.deps.store.getSettings(entry.plugin.id), EMPTY_SECRET_METADATA];

    const currentSecrets = this.buildSecretStateMap(entry, storedSecretMetadata);
    const validation = validatePluginSettingsUpdate({
      schema: entry.schema,
      currentValues: storedSettings?.values ?? EMPTY_VALUES,
      currentSecrets,
      update: parsedBody.data,
    });

    if (!validation.ok) {
      const firstMessage = Object.values(validation.fieldErrors)[0] ?? 'Plugin settings validation failed.';
      throw new KinloomHttpError(422, 'VALIDATION_ERROR', firstMessage, {
        field_errors: validation.fieldErrors,
      });
    }

    const nowIso = this.deps.ports.clock.nowIso();
    const saved = await this.deps.store.savePluginSettings({
      pluginId: entry.plugin.id,
      values: validation.nextValues,
      secretMutations: validation.secretMutations,
      updatedBy: params.updatedBy,
      updatedAt: nowIso,
    });
    invalidatePluginSettingsReadCache(this.deps.store, entry.plugin.id);
    if (entry.plugin.id === PRONUNCIATION_PLUGIN_ID) {
      invalidatePronunciationSettingsCache(this.deps.store);
    }
    if (this.settingsCacheTtlMs > 0) {
      this.readCache.set(entry.plugin.id, {
        store: this.deps.store,
        epoch: getPluginSettingsCacheEpoch(this.deps.store, entry.plugin.id),
        settings: saved.settings,
        secretMetadata: saved.secretMetadata,
        hasLoadedSecretMetadata: true,
        hydratedClockMs: readPluginSettingsCacheClockMs(this.deps.ports.clock),
      });
    } else {
      this.readCache.delete(entry.plugin.id);
    }

    const nextSecrets = this.buildSecretStateMap(entry, saved.secretMetadata);
    const configuredSecrets = this.toConfiguredMap(nextSecrets);

    if (typeof entry.plugin.onSettingsUpdated === 'function') {
      try {
        await entry.plugin.onSettingsUpdated({
          values: { ...saved.settings.values },
          configuredSecrets,
        });
      } catch (error) {
        this.reportPluginError(entry.plugin.id, error);
      }
    }

    return this.buildSnapshotFromState(
      entry,
      saved.settings,
      saved.secretMetadata,
      nextSecrets,
      saved.settings.updated_at,
      saved.settings.updated_by
    );
  }

  private buildSecretStateMap(
    entry: CompiledConfigurablePlugin,
    storedMetadata: Readonly<Record<string, StoredPluginSecretMetadata>>
  ): Record<string, PluginSecretFieldState> {
    const out: Record<string, PluginSecretFieldState> = {};
    for (const key of entry.secretKeys) {
      const meta = storedMetadata[key];
      out[key] = {
        configured: meta?.configured === true,
        updated_at: meta?.configured === true ? (meta.updated_at ?? null) : null,
      };
    }
    return out;
  }

  private toConfiguredMap(
    secrets: Readonly<Record<string, PluginSecretFieldState>>
  ): Readonly<Record<string, boolean>> {
    const out: Record<string, boolean> = {};
    for (const [key, state] of Object.entries(secrets)) {
      out[key] = state.configured;
    }
    return out;
  }

  /**
   * Builds a strictly per-call ports view whose `pluginSettingsStore` serves the already-fetched
   * settings and secret metadata for `pluginId`, eliminating duplicate storage reads when plugin
   * `getStatus`/`getReadonlySettings` hooks hydrate their own settings during `listPluginSettings`.
   */
  private createScopedPorts(
    pluginId: string,
    storedSettings: StoredPluginSettingsRecord | null,
    storedSecretMetadata: Readonly<Record<string, StoredPluginSecretMetadata>>,
    hasLoadedSecretMetadata: boolean
  ): KinloomServerPorts {
    const baseStore = this.deps.ports.pluginSettingsStore;
    if (!baseStore || baseStore !== this.deps.store) {
      return this.deps.ports;
    }
    const baseGetSecretValue = baseStore.getSecretValue?.bind(baseStore);
    const scopedStore: PluginSettingsStore = {
      ...(baseStore.adapterKind !== undefined ? { adapterKind: baseStore.adapterKind } : {}),
      getSettings: (requestedId) =>
        requestedId === pluginId ? Promise.resolve(storedSettings) : baseStore.getSettings(requestedId),
      getSecretMetadata: (requestedId) =>
        requestedId === pluginId && hasLoadedSecretMetadata
          ? Promise.resolve(storedSecretMetadata)
          : baseStore.getSecretMetadata(requestedId),
      ...(baseGetSecretValue ? { getSecretValue: baseGetSecretValue } : {}),
      savePluginSettings: (params) => baseStore.savePluginSettings(params),
    };
    return {
      ...this.deps.ports,
      pluginSettingsStore: scopedStore,
    };
  }

  private async buildSnapshot(entry: CompiledConfigurablePlugin): Promise<PluginSettingsSnapshot> {
    let storedSettings: StoredPluginSettingsRecord | null = null;
    let storedSecretMetadata: Readonly<Record<string, StoredPluginSecretMetadata>> = EMPTY_SECRET_METADATA;
    const store = this.deps.store;
    const needsSecrets = entry.secretKeys.length > 0;
    let cacheHit = false;
    let fetchStartEpoch = 0;

    if (store) {
      fetchStartEpoch = getPluginSettingsCacheEpoch(store, entry.plugin.id);
      if (this.settingsCacheTtlMs > 0) {
        const cached = this.readCache.get(entry.plugin.id);
        const nowMs = readPluginSettingsCacheClockMs(this.deps.ports.clock);
        if (
          cached &&
          cached.store === store &&
          cached.epoch === fetchStartEpoch &&
          (!needsSecrets || cached.hasLoadedSecretMetadata) &&
          nowMs >= cached.hydratedClockMs &&
          nowMs - cached.hydratedClockMs < this.settingsCacheTtlMs
        ) {
          storedSettings = cached.settings;
          storedSecretMetadata = cached.secretMetadata;
          cacheHit = true;
        }
      }

      if (!cacheHit) {
        if (needsSecrets) {
          [storedSettings, storedSecretMetadata] = await Promise.all([
            store.getSettings(entry.plugin.id),
            store.getSecretMetadata(entry.plugin.id),
          ]);
        } else {
          storedSettings = await store.getSettings(entry.plugin.id);
        }
      }
    }

    const secrets = this.buildSecretStateMap(entry, storedSecretMetadata);
    const snapshot = await this.buildSnapshotFromState(
      entry,
      storedSettings,
      storedSecretMetadata,
      secrets,
      storedSettings?.updated_at ?? null,
      storedSettings?.updated_by ?? null
    );

    if (
      store &&
      !cacheHit &&
      this.settingsCacheTtlMs > 0 &&
      getPluginSettingsCacheEpoch(store, entry.plugin.id) === fetchStartEpoch
    ) {
      this.readCache.set(entry.plugin.id, {
        store,
        epoch: fetchStartEpoch,
        settings: storedSettings,
        secretMetadata: storedSecretMetadata,
        hasLoadedSecretMetadata: needsSecrets,
        hydratedClockMs: readPluginSettingsCacheClockMs(this.deps.ports.clock),
      });
    }

    return snapshot;
  }

  private async buildSnapshotFromState(
    entry: CompiledConfigurablePlugin,
    storedSettings: StoredPluginSettingsRecord | null,
    storedSecretMetadata: Readonly<Record<string, StoredPluginSecretMetadata>>,
    secrets: Readonly<Record<string, PluginSecretFieldState>>,
    updatedAt: string | null,
    updatedBy: string | null
  ): Promise<PluginSettingsSnapshot> {
    const storedValues = storedSettings?.values ?? EMPTY_VALUES;
    const mergedValues: Record<string, PluginSettingScalarValue> = { ...entry.defaultValues };
    let dynamicValuesValid = true;

    for (const key of entry.editableKeys) {
      if (Object.hasOwn(storedValues, key)) {
        const val = storedValues[key] ?? null;
        if (!isValidPluginSettingScalar(val)) {
          dynamicValuesValid = false;
        }
        mergedValues[key] = val;
      }
    }

    const configuredSecrets = this.toConfiguredMap(secrets);
    const resolvedReadonly: Record<string, PluginSettingScalarValue> = { ...entry.defaultReadonlyValues };

    const hasReadonlyHook = typeof entry.plugin.getReadonlySettings === 'function';
    const hasStatusHook = typeof entry.plugin.getStatus === 'function';
    const scopedPorts =
      hasReadonlyHook || hasStatusHook
        ? this.createScopedPorts(
            entry.plugin.id,
            storedSettings,
            storedSecretMetadata,
            entry.secretKeys.length > 0 || storedSecretMetadata !== EMPTY_SECRET_METADATA
          )
        : this.deps.ports;

    if (hasReadonlyHook && entry.plugin.getReadonlySettings) {
      const readonlyCtxValues: Record<string, PluginSettingScalarValue> = { ...mergedValues };
      for (const preserveKey of entry.preserveKeys) {
        if (!Object.hasOwn(readonlyCtxValues, preserveKey) && Object.hasOwn(storedValues, preserveKey)) {
          readonlyCtxValues[preserveKey] = storedValues[preserveKey] ?? null;
        }
      }
      try {
        const dynamicReadonly = await entry.plugin.getReadonlySettings({
          siteConfig: this.deps.siteConfig,
          ports: scopedPorts,
          mode: this.deps.mode,
          values: readonlyCtxValues,
          configuredSecrets,
        });
        for (const key of entry.readonlyKeys) {
          if (Object.hasOwn(dynamicReadonly, key)) {
            const sanitized = sanitizeReadonlyValue(dynamicReadonly[key]);
            if (!isValidPluginSettingScalar(sanitized)) {
              dynamicValuesValid = false;
            }
            resolvedReadonly[key] = sanitized;
          }
        }
      } catch (error) {
        this.reportPluginError(entry.plugin.id, error);
      }
    }

    let status: PluginRuntimeStatus | null = entry.defaultStatus;
    if (hasStatusHook && entry.plugin.getStatus) {
      try {
        const probe = await entry.plugin.getStatus({
          siteConfig: this.deps.siteConfig,
          ports: scopedPorts,
          mode: this.deps.mode,
        });
        const parsedStatus = PluginRuntimeStatusSchema.safeParse(probe.status);
        if (parsedStatus.success) {
          status = parsedStatus.data;
        }
      } catch (error) {
        this.reportPluginError(entry.plugin.id, error);
      }
    }

    let secretsValid = true;
    for (const state of Object.values(secrets)) {
      if (typeof state.configured !== 'boolean' || !isValidNonEmptyNullableString(state.updated_at)) {
        secretsValid = false;
        break;
      }
    }

    const candidate = {
      plugin_id: entry.plugin.id,
      plugin_name: entry.plugin.name,
      plugin_version: entry.version,
      status: status ?? entry.plugin.status ?? 'active',
      schema: entry.serializedSchema,
      values: mergedValues,
      secrets,
      readonly_values: resolvedReadonly,
      updated_at: updatedAt,
      updated_by: updatedBy,
    };

    if (
      entry.staticFieldsValid &&
      status !== null &&
      dynamicValuesValid &&
      secretsValid &&
      isValidNonEmptyNullableString(updatedAt) &&
      isValidNonEmptyNullableString(updatedBy)
    ) {
      return candidate as PluginSettingsSnapshot;
    }

    return PluginSettingsSnapshotSchema.parse(candidate);
  }

  private reportPluginError(pluginId: string, error: unknown): void {
    try {
      this.deps.onPluginError?.(pluginId, error);
    } catch {
      // Isolate error reporter failures so settings administration remains available.
    }
  }
}
