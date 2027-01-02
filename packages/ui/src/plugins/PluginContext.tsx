import type {
  ArchiveBundle,
  ArchiveCapabilities,
  ArchiveSessionState,
  EntityType,
  KinloomSiteConfig,
  Narrative,
  Person,
  Place,
  PluginSettingsSnapshot,
} from '@kinloom/core';
import type React from 'react';
import {
  createContext,
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { PluginApiClient } from '../adapters/pluginApiClient.js';
import statusShellStyles from '../components/ArchiveStatusShell.module.css';
import type {
  EntityCreateFormEntry,
  EntityEditFormEntry,
} from '../components/wiki/entityForms/fieldTypes.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import {
  createPluginBridgeStore,
  getSiblingPluginHostRenderer,
  PluginBridgeContext,
  SiblingPluginHostSlot,
} from '../context/pluginBridge.js';
import { cx } from '../lib/cx.js';
import type {
  KinloomMediaRenderer,
  KinloomUiPlugin,
  KinloomUiPluginRoute,
  KinloomUiPluginSlotContext,
  KinloomUiPluginSlotName,
} from './types.js';
import type {
  CompiledKinloomOnboardingStep,
  CompiledKinloomTutorialChapter,
  CompiledKinloomUiPlugins,
} from './validatePlugins.js';

export type {
  CompiledKinloomOnboardingStep,
  CompiledKinloomTutorialChapter,
} from './validatePlugins.js';

export interface PluginSettingsSyncEvent {
  readonly pluginId: string;
  readonly snapshot?: PluginSettingsSnapshot;
  readonly source: 'plugin-settings-section' | 'plugin-panel';
}

export type PluginSettingsListener = (event: PluginSettingsSyncEvent) => void;

export interface KinloomPluginContextValue {
  readonly plugins: readonly KinloomUiPlugin[];
  readonly routes: readonly (KinloomUiPluginRoute & { pluginId: string })[];
  readonly mediaRenderers: readonly KinloomMediaRenderer[];
  readonly entityEditForms: Readonly<Partial<Record<EntityType, EntityEditFormEntry>>>;
  readonly entityCreateForms: Readonly<Partial<Record<EntityType, EntityCreateFormEntry>>>;
  readonly onboardingSteps: readonly CompiledKinloomOnboardingStep[];
  readonly tutorialChapters: readonly CompiledKinloomTutorialChapter[];
  readonly apiClient: PluginApiClient;
  readonly subscribePluginSettings: (pluginId: string | '*', listener: PluginSettingsListener) => () => void;
  readonly notifyPluginSettingsUpdated: (event: PluginSettingsSyncEvent) => void;
}

export interface KinloomPluginRuntimeContext {
  readonly siteConfig: KinloomSiteConfig;
  readonly baseUrl: string;
  readonly session: ArchiveSessionState | null;
  readonly capabilities: ArchiveCapabilities;
  readonly bundle: ArchiveBundle | null;
  readonly apiClient: PluginApiClient;
  readonly getDeceasedPersonById: (personId: string) => Person | null;
  readonly searchDeceasedPeople: (query: string, limit?: number) => readonly Person[];
}

const EMPTY_PLUGINS: readonly KinloomUiPlugin[] = [];
const EMPTY_EDIT_FORMS: Readonly<Partial<Record<EntityType, EntityEditFormEntry>>> = {};
const EMPTY_CREATE_FORMS: Readonly<Partial<Record<EntityType, EntityCreateFormEntry>>> = {};
const EMPTY_COMPILED_PLUGINS: CompiledKinloomUiPlugins = {
  plugins: EMPTY_PLUGINS,
  routes: [],
  mediaRenderers: [],
  entityEditForms: EMPTY_EDIT_FORMS,
  entityCreateForms: EMPTY_CREATE_FORMS,
  onboardingSteps: [],
  tutorialChapters: [],
};
let cachedDefaultPluginApiClient: Promise<PluginApiClient> | null = null;
function loadDefaultPluginApiClient(): Promise<PluginApiClient> {
  if (!cachedDefaultPluginApiClient) {
    cachedDefaultPluginApiClient = import('../adapters/pluginApiClient.js').then((mod) =>
      mod.createHttpPluginApiClient()
    );
  }
  return cachedDefaultPluginApiClient;
}

const DEFAULT_PLUGIN_API_CLIENT: PluginApiClient = {
  resolveUrl(path: string): string {
    return path.startsWith('/') ? path : `/${path}`;
  },
  async requestJson(path, parse, init) {
    const client = await loadDefaultPluginApiClient();
    return client.requestJson(path, parse, init);
  },
  async uploadMultipart(path, formData, parse, options) {
    const client = await loadDefaultPluginApiClient();
    return client.uploadMultipart(path, formData, parse, options);
  },
  async deleteNoContent(path, options) {
    const client = await loadDefaultPluginApiClient();
    return client.deleteNoContent(path, options);
  },
};

type ValidatePluginsModule = typeof import('./validatePlugins.js');
let cachedValidatePluginsModule: ValidatePluginsModule | null = null;
let validatePluginsModulePromise: Promise<ValidatePluginsModule> | null = null;

function loadValidatePluginsModule(): Promise<ValidatePluginsModule> {
  if (cachedValidatePluginsModule) {
    return Promise.resolve(cachedValidatePluginsModule);
  }
  if (!validatePluginsModulePromise) {
    validatePluginsModulePromise = import('./validatePlugins.js').then((mod) => {
      cachedValidatePluginsModule = mod;
      return mod;
    });
  }
  return validatePluginsModulePromise;
}

function buildProvisionalCompiledPlugins(plugins: readonly KinloomUiPlugin[]): CompiledKinloomUiPlugins {
  const routes: (KinloomUiPluginRoute & { pluginId: string })[] = [];
  const mediaRenderers: KinloomMediaRenderer[] = [];
  const entityEditForms: Partial<Record<EntityType, EntityEditFormEntry>> = {};
  const entityCreateForms: Partial<Record<EntityType, EntityCreateFormEntry>> = {};
  const onboardingSteps: CompiledKinloomOnboardingStep[] = [];
  const tutorialChapters: CompiledKinloomTutorialChapter[] = [];

  for (const plugin of plugins) {
    if (plugin.routes) {
      for (const route of plugin.routes) {
        routes.push({ ...route, pluginId: plugin.id });
      }
    }
    if (plugin.mediaRenderers) {
      mediaRenderers.push(...plugin.mediaRenderers);
    }
    if (plugin.entityEditForms) {
      Object.assign(entityEditForms, plugin.entityEditForms);
    }
    if (plugin.entityCreateForms) {
      Object.assign(entityCreateForms, plugin.entityCreateForms);
    }
    if (Array.isArray(plugin.onboardingSteps)) {
      for (const step of plugin.onboardingSteps) {
        onboardingSteps.push({ ...step, pluginId: plugin.id });
      }
    }
    if (Array.isArray(plugin.tutorialChapters)) {
      for (const chapter of plugin.tutorialChapters) {
        tutorialChapters.push({
          ...chapter,
          source: 'plugin',
          pluginId: plugin.id,
          pluginName: plugin.name,
        });
      }
    }
  }

  return {
    plugins,
    routes,
    mediaRenderers,
    entityEditForms,
    entityCreateForms,
    onboardingSteps,
    tutorialChapters,
  };
}

const NOOP_UNSUBSCRIBE = (): void => {};
const NOOP_SUBSCRIBE = (): (() => void) => NOOP_UNSUBSCRIBE;
const NOOP_NOTIFY = (): void => {};

const KinloomPluginContext = createContext<KinloomPluginContextValue>({
  plugins: EMPTY_PLUGINS,
  routes: [],
  mediaRenderers: [],
  entityEditForms: EMPTY_EDIT_FORMS,
  entityCreateForms: EMPTY_CREATE_FORMS,
  onboardingSteps: [],
  tutorialChapters: [],
  apiClient: DEFAULT_PLUGIN_API_CLIENT,
  subscribePluginSettings: NOOP_SUBSCRIBE,
  notifyPluginSettingsUpdated: NOOP_NOTIFY,
});

export interface KinloomPluginProviderProps {
  plugins?: readonly KinloomUiPlugin[] | undefined;
  apiClient?: PluginApiClient | undefined;
  children: React.ReactNode;
}

interface PluginSettingsSubscription {
  readonly pluginId: string | '*';
  readonly listener: PluginSettingsListener;
}

export const KinloomPluginProvider: React.FC<KinloomPluginProviderProps> = ({
  plugins = EMPTY_PLUGINS,
  apiClient = DEFAULT_PLUGIN_API_CLIENT,
  children,
}) => {
  const [bridgeStore] = useState(createPluginBridgeStore);
  const subscriptionsRef = useRef<Set<PluginSettingsSubscription>>(new Set());

  const subscribePluginSettings = useCallback(
    (pluginId: string | '*', listener: PluginSettingsListener): (() => void) => {
      const entry: PluginSettingsSubscription = { pluginId, listener };
      subscriptionsRef.current.add(entry);
      return () => {
        subscriptionsRef.current.delete(entry);
      };
    },
    []
  );

  const notifyPluginSettingsUpdated = useCallback((event: PluginSettingsSyncEvent): void => {
    for (const sub of [...subscriptionsRef.current]) {
      if (sub.pluginId !== '*' && sub.pluginId !== event.pluginId) {
        continue;
      }
      try {
        sub.listener(event);
      } catch {
        // Isolate subscriber failures so one panel error cannot block sibling updates.
      }
    }
  }, []);

  const [validatedState, setValidatedState] = useState<{
    readonly source: readonly KinloomUiPlugin[];
    readonly compiled: CompiledKinloomUiPlugins;
    readonly error: Error | null;
  } | null>(null);

  useEffect(() => {
    if (plugins.length === 0) {
      return;
    }
    let cancelled = false;
    void loadValidatePluginsModule().then((mod) => {
      if (cancelled) {
        return;
      }
      try {
        const compiled = mod.validateAndCompileUiPlugins(plugins);
        setValidatedState({ source: plugins, compiled, error: null });
      } catch (err) {
        setValidatedState({
          source: plugins,
          compiled: EMPTY_COMPILED_PLUGINS,
          error: err instanceof Error ? err : new Error(String(err)),
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [plugins]);

  if (plugins.length > 0 && validatedState?.source === plugins && validatedState.error) {
    throw validatedState.error;
  }

  const compiledPlugins = useMemo<CompiledKinloomUiPlugins>(() => {
    if (plugins.length === 0) {
      return EMPTY_COMPILED_PLUGINS;
    }
    if (validatedState?.source === plugins) {
      return validatedState.compiled;
    }
    if (cachedValidatePluginsModule) {
      return cachedValidatePluginsModule.validateAndCompileUiPlugins(plugins);
    }
    return buildProvisionalCompiledPlugins(plugins);
  }, [plugins, validatedState]);

  const value = useMemo<KinloomPluginContextValue>(
    () => ({
      ...compiledPlugins,
      apiClient,
      subscribePluginSettings,
      notifyPluginSettingsUpdated,
    }),
    [compiledPlugins, apiClient, subscribePluginSettings, notifyPluginSettingsUpdated]
  );

  const siblingHosts: React.ReactNode[] = [];
  const wrappingPlugins: KinloomUiPlugin[] = [];
  for (const plugin of plugins) {
    if (!plugin.provider) {
      continue;
    }
    const renderHost = getSiblingPluginHostRenderer(plugin.provider);
    if (renderHost) {
      siblingHosts.push(<SiblingPluginHostSlot key={plugin.id} renderHost={renderHost} />);
    } else {
      wrappingPlugins.push(plugin);
    }
  }

  const wrappedChildren = wrappingPlugins.reduceRight<React.ReactNode>((acc, plugin) => {
    if (!plugin.provider) {
      return acc;
    }
    const Provider = plugin.provider;
    return <Provider key={plugin.id}>{acc}</Provider>;
  }, children);

  return (
    <KinloomPluginContext.Provider value={value}>
      <PluginBridgeContext.Provider value={bridgeStore}>
        {siblingHosts}
        {wrappedChildren}
      </PluginBridgeContext.Provider>
    </KinloomPluginContext.Provider>
  );
};

export function useKinloomPlugins(): KinloomPluginContextValue {
  return useContext(KinloomPluginContext);
}

function isDeceasedPublicPerson(person: Person): boolean {
  return !person.is_living && person.full_name !== 'Living';
}

/**
 * Typed runtime context for UI plugin routes and slot components.
 * Exposes archive session, capabilities, CSRF-safe PluginApiClient, and strictly
 * deceased-only ancestor lookup helpers.
 */
export function useKinloomPluginContext(): KinloomPluginRuntimeContext {
  const { siteConfig, baseUrl, session, capabilities, bundle, peopleById } = useArchiveData();
  const { apiClient } = useKinloomPlugins();

  const getDeceasedPersonById = useCallback(
    (personId: string): Person | null => {
      const found = peopleById.get(personId);
      if (!found || !isDeceasedPublicPerson(found)) {
        return null;
      }
      return found;
    },
    [peopleById]
  );

  const searchDeceasedPeople = useCallback(
    (query: string, limit = 20): readonly Person[] => {
      if (!bundle) {
        return [];
      }
      const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
      const needle = query.trim().toLowerCase();
      const matched: Person[] = [];
      for (const person of bundle.people) {
        if (!isDeceasedPublicPerson(person)) {
          continue;
        }
        if (needle.length > 0) {
          const nameMatch = person.full_name.toLowerCase().includes(needle);
          const altMatch = (person.alt_names ?? []).some((alt) => alt.toLowerCase().includes(needle));
          if (!nameMatch && !altMatch) {
            continue;
          }
        }
        matched.push(person);
      }
      return matched.toSorted((a, b) => a.full_name.localeCompare(b.full_name)).slice(0, safeLimit);
    },
    [bundle]
  );

  return useMemo<KinloomPluginRuntimeContext>(
    () => ({
      siteConfig,
      baseUrl,
      session,
      capabilities,
      bundle,
      apiClient,
      getDeceasedPersonById,
      searchDeceasedPeople,
    }),
    [
      siteConfig,
      baseUrl,
      session,
      capabilities,
      bundle,
      apiClient,
      getDeceasedPersonById,
      searchDeceasedPeople,
    ]
  );
}

export interface PluginSlotProps {
  name: KinloomUiPluginSlotName;
  person?: Person | undefined;
  place?: Place | undefined;
  narrative?: Narrative | undefined;
  className?: string | undefined;
  as?: 'div' | 'fragment' | undefined;
}

/**
 * Renders every plugin contribution registered for `name`.
 * Returns `null` when no plugins contribute output so empty slots add zero DOM clutter.
 */
export const PluginSlot = memo<PluginSlotProps>(function PluginSlot({
  name,
  person,
  place,
  narrative,
  className,
  as = 'div',
}) {
  const { plugins } = useKinloomPlugins();
  const { bundle, siteConfig, baseUrl, session, capabilities } = useArchiveData();

  if (plugins.length === 0) {
    return null;
  }

  const slotCtx: KinloomUiPluginSlotContext = {
    bundle,
    siteConfig,
    baseUrl,
    session,
    capabilities,
    person,
    place,
    narrative,
  };

  const rendered: React.ReactNode[] = [];
  for (const plugin of plugins) {
    const renderer = plugin.slots?.[name];
    if (!renderer) {
      continue;
    }
    const output = renderer(slotCtx);
    if (output !== null && output !== undefined && output !== false) {
      rendered.push(
        as === 'fragment' ? (
          <Fragment key={`${plugin.id}:${name}`}>{output}</Fragment>
        ) : (
          <div key={`${plugin.id}:${name}`} className={'kinloom-plugin-slot-item'} data-plugin-id={plugin.id}>
            {output}
          </div>
        )
      );
    }
  }

  if (rendered.length === 0) {
    return null;
  }

  if (as === 'fragment') {
    return <>{rendered}</>;
  }

  return (
    <div
      className={cx(
        statusShellStyles,
        className ? `kinloom-plugin-slot ${className}` : 'kinloom-plugin-slot'
      )}
      data-slot={name}
    >
      {rendered}
    </div>
  );
});
