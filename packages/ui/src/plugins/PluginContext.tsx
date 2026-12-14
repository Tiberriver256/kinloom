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
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { createHttpPluginApiClient, type PluginApiClient } from '../adapters/pluginApiClient.js';
import statusShellStyles from '../components/ArchiveStatusShell.module.css';
import type {
  EntityCreateFormEntry,
  EntityEditFormEntry,
} from '../components/wiki/entityForms/fieldTypes.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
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
const DEFAULT_PLUGIN_API_CLIENT: PluginApiClient = createHttpPluginApiClient();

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

export interface PluginPortalEntry {
  readonly id: string;
  readonly container: Element;
  readonly element: React.ReactNode;
}

export interface PluginPortalRegistry {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => readonly PluginPortalEntry[];
  readonly upsert: (id: string, container: Element, element: React.ReactNode) => void;
  readonly remove: (id: string) => void;
}

function createPluginPortalRegistry(): PluginPortalRegistry {
  const entries = new Map<string, PluginPortalEntry>();
  const listeners = new Set<() => void>();
  let snapshot: readonly PluginPortalEntry[] = [];
  const emit = (): void => {
    snapshot = [...entries.values()];
    for (const listener of listeners) {
      listener();
    }
  };
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    upsert: (id, container, element) => {
      const prev = entries.get(id);
      if (prev && prev.container === container && prev.element === element) {
        return;
      }
      entries.set(id, { id, container, element });
      emit();
    },
    remove: (id) => {
      if (entries.delete(id)) {
        emit();
      }
    },
  };
}

const PluginPortalRegistryContext = createContext<PluginPortalRegistry | null>(null);

export function usePluginPortalRegistry(): PluginPortalRegistry | null {
  return useContext(PluginPortalRegistryContext);
}

export function usePluginPortalMount(
  registry: PluginPortalRegistry | null,
  getTarget: () => Element | null,
  element: React.ReactNode
): void {
  const portalId = useId();

  useLayoutEffect(() => {
    if (!registry) {
      return;
    }
    const target = getTarget();
    if (!target || element === null) {
      registry.remove(portalId);
      return;
    }
    registry.upsert(portalId, target, element);
  }, [registry, portalId, getTarget, element]);
  useLayoutEffect(() => () => registry?.remove(portalId), [registry, portalId]);
}

function wrapWithPluginProviders(
  plugins: readonly KinloomUiPlugin[],
  content: React.ReactNode
): React.ReactNode {
  return plugins.reduceRight<React.ReactNode>((acc, plugin) => {
    if (!plugin.provider) {
      return acc;
    }
    const Provider = plugin.provider;
    return <Provider key={plugin.id}>{acc}</Provider>;
  }, content);
}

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

export type KinloomPluginProviderHosting = 'wrap' | 'portal';

export interface KinloomPluginProviderProps {
  plugins?: readonly KinloomUiPlugin[] | undefined;
  apiClient?: PluginApiClient | undefined;
  /**
   * Controls how plugin `provider` components are mounted:
   * - `'wrap'` (default): wraps `children` directly for backward-compatible standalone usage.
   * - `'portal'`: keeps `children` mounted without subtree remounts when plugins hydrate later;
   *   plugin providers mount inside `<PluginProvidersPortalHost />` around portaled slots and routes.
   */
  providerHosting?: KinloomPluginProviderHosting | undefined;
  children: React.ReactNode;
}

interface PluginSettingsSubscription {
  readonly pluginId: string | '*';
  readonly listener: PluginSettingsListener;
}

export const KinloomPluginProvider: React.FC<KinloomPluginProviderProps> = ({
  plugins = EMPTY_PLUGINS,
  apiClient = DEFAULT_PLUGIN_API_CLIENT,
  providerHosting = 'wrap',
  children,
}) => {
  const [portalRegistry] = useState<PluginPortalRegistry | null>(() =>
    providerHosting === 'portal' ? createPluginPortalRegistry() : null
  );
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

  if (portalRegistry) {
    return (
      <KinloomPluginContext.Provider value={value}>
        <PluginPortalRegistryContext.Provider value={portalRegistry}>
          {children}
        </PluginPortalRegistryContext.Provider>
      </KinloomPluginContext.Provider>
    );
  }

  return (
    <KinloomPluginContext.Provider value={value}>
      {wrapWithPluginProviders(plugins, children)}
    </KinloomPluginContext.Provider>
  );
};

const EMPTY_PORTAL_ENTRIES: readonly PluginPortalEntry[] = [];
const EMPTY_PORTAL_SNAPSHOT = (): readonly PluginPortalEntry[] => EMPTY_PORTAL_ENTRIES;

/**
 * Mounts plugin `provider` trees in a sibling subtree when `KinloomPluginProvider` uses
 * `providerHosting="portal"`. All portaled plugin slots and plugin routes render inside
 * these providers so core application routes never remount when plugins hydrate asynchronously.
 */
export const PluginProvidersPortalHost: React.FC = memo(function PluginProvidersPortalHost() {
  const { plugins } = useKinloomPlugins();
  const registry = usePluginPortalRegistry();
  const entries = useSyncExternalStore(
    registry ? registry.subscribe : NOOP_SUBSCRIBE,
    registry ? registry.getSnapshot : EMPTY_PORTAL_SNAPSHOT,
    EMPTY_PORTAL_SNAPSHOT
  );

  if (!registry) {
    return null;
  }

  const portals = entries.map((entry) => createPortal(entry.element, entry.container, entry.id));
  return <>{wrapWithPluginProviders(plugins, portals)}</>;
});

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

function renderPluginSlotItems(
  plugins: readonly KinloomUiPlugin[],
  name: KinloomUiPluginSlotName,
  slotCtx: KinloomUiPluginSlotContext,
  as: 'div' | 'fragment'
): React.ReactNode[] {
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
  return rendered;
}

const PluginSlotPortal: React.FC<{
  readonly registry: PluginPortalRegistry;
  readonly name: KinloomUiPluginSlotName;
  readonly className?: string | undefined;
  readonly as: 'div' | 'fragment';
  readonly rendered: readonly React.ReactNode[];
}> = ({ registry, name, className, as, rendered }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fragmentMarkerRef = useRef<HTMLTemplateElement | null>(null);
  const portalContent = useMemo(() => <Suspense fallback={null}>{rendered}</Suspense>, [rendered]);

  const getTarget = useCallback(
    () => (as === 'fragment' ? (fragmentMarkerRef.current?.parentElement ?? null) : containerRef.current),
    [as]
  );

  usePluginPortalMount(registry, getTarget, portalContent);

  return as === 'fragment' ? (
    <template ref={fragmentMarkerRef} />
  ) : (
    <div
      ref={containerRef}
      className={cx(
        statusShellStyles,
        className ? `kinloom-plugin-slot ${className}` : 'kinloom-plugin-slot'
      )}
      data-slot={name}
    />
  );
};

/**
 * Renders every plugin contribution registered for `name`.
 * Returns `null` when no plugins contribute output so empty slots add zero DOM clutter.
 */
export const PluginSlot: React.FC<PluginSlotProps> = memo(function PluginSlot({
  name,
  person,
  place,
  narrative,
  className,
  as = 'div',
}) {
  const { plugins } = useKinloomPlugins();
  const { bundle, siteConfig, baseUrl, session, capabilities } = useArchiveData();
  const portalRegistry = usePluginPortalRegistry();

  if (plugins.length === 0) {
    return null;
  }

  const rendered = renderPluginSlotItems(
    plugins,
    name,
    { bundle, siteConfig, baseUrl, session, capabilities, person, place, narrative },
    as
  );

  if (rendered.length === 0) {
    return null;
  }

  if (portalRegistry) {
    return (
      <PluginSlotPortal
        registry={portalRegistry}
        name={name}
        className={className}
        as={as}
        rendered={rendered}
      />
    );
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
