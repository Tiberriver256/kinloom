import '@kinloom/ui/styles/archival.css';
import {
  type ArchiveDataSource,
  type KinloomSiteConfig,
  type OnboardingSessionResponse,
  type Pronunciation,
  parseKinloomConfig,
} from '@kinloom/core';
import {
  createHttpWikiDataSource,
  parseOnboardingSessionResponse,
  parsePronunciationLexiconResponse,
  parseSessionResponse,
} from '@kinloom/ui/adapters/httpWikiDataSource';
import {
  type InitialAuthState,
  installGlobalErrorHandlers,
  KinloomApp,
  type KinloomUiPlugin,
} from '@kinloom/ui/app';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom/client';

export interface BootstrapEnvelope {
  readonly siteConfig: KinloomSiteConfig;
  readonly authenticated: boolean;
  readonly enabledServerPlugins: readonly string[] | null;
  readonly authState?: InitialAuthState | undefined;
  readonly pronunciations?: Readonly<Record<string, Pronunciation>> | undefined;
  readonly onboarding?: OnboardingSessionResponse | undefined;
}

interface RawBootstrapResponse {
  readonly siteConfig?: unknown;
  readonly authenticated?: unknown;
  readonly enabledServerPlugins?: unknown;
  readonly session?: unknown;
  readonly capabilities?: unknown;
  readonly authProviders?: unknown;
  readonly pronunciations?: unknown;
  readonly onboarding?: unknown;
}

function buildFallbackSiteConfig(): KinloomSiteConfig {
  return parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Family Archive',
      familyName: 'Family',
      gedcomSourceName: 'KINLOOM_ARCHIVE',
      description: 'Private archival family history explorer.',
    },
  });
}

function buildFallbackEnvelope(): BootstrapEnvelope {
  return {
    siteConfig: buildFallbackSiteConfig(),
    authenticated: false,
    enabledServerPlugins: null,
  };
}

function isRawBootstrapResponse(value: unknown): value is RawBootstrapResponse {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseBootstrapPayload(raw: unknown): BootstrapEnvelope {
  if (!isRawBootstrapResponse(raw) || raw.siteConfig === undefined) {
    return buildFallbackEnvelope();
  }
  const siteConfig = parseKinloomConfig(raw.siteConfig);
  const authenticated = Boolean(raw.authenticated);
  const enabledServerPlugins = Array.isArray(raw.enabledServerPlugins)
    ? raw.enabledServerPlugins.filter((id): id is string => typeof id === 'string')
    : null;

  let authState: InitialAuthState | undefined;
  if (raw.session !== undefined && raw.capabilities !== undefined) {
    try {
      authState = parseSessionResponse(raw);
    } catch {
      authState = undefined;
    }
  }

  let pronunciations: Readonly<Record<string, Pronunciation>> | undefined;
  if (raw.pronunciations !== undefined) {
    try {
      pronunciations = parsePronunciationLexiconResponse(raw);
    } catch {
      pronunciations = undefined;
    }
  }

  let onboarding: OnboardingSessionResponse | undefined;
  if (raw.onboarding !== undefined) {
    try {
      onboarding = parseOnboardingSessionResponse(raw.onboarding);
    } catch {
      onboarding = undefined;
    }
  }

  return {
    siteConfig,
    authenticated,
    enabledServerPlugins,
    ...(authState !== undefined ? { authState } : {}),
    ...(pronunciations !== undefined ? { pronunciations } : {}),
    ...(onboarding !== undefined ? { onboarding } : {}),
  };
}

function consumePreloadedBootstrapPromise(): Promise<Response> | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const win = window as Window & { __KINLOOM_BOOTSTRAP_PROMISE__?: Promise<Response> | undefined };
  const pending = win.__KINLOOM_BOOTSTRAP_PROMISE__;
  if (!pending) {
    return null;
  }
  delete win.__KINLOOM_BOOTSTRAP_PROMISE__;
  return pending;
}

export async function fetchRuntimeBootstrap(fetchImpl?: typeof fetch): Promise<BootstrapEnvelope> {
  const init: RequestInit = {
    credentials: 'same-origin',
    headers: {
      accept: 'application/json',
    },
  };
  const resolvedFetch: typeof fetch = fetchImpl ?? ((input, reqInit) => globalThis.fetch(input, reqInit));
  try {
    const preloaded = fetchImpl === undefined ? consumePreloadedBootstrapPromise() : null;
    let res = preloaded ? await preloaded : await resolvedFetch('/api/bootstrap', init);
    if (res.status === 404 || res.status >= 500) {
      res = await resolvedFetch('/api/site-config', init);
    }
    if (!res.ok) {
      return buildFallbackEnvelope();
    }
    const raw: unknown = await res.json();
    return parseBootstrapPayload(raw);
  } catch {
    return buildFallbackEnvelope();
  }
}

type WorkerUiPluginKey =
  | 'narrative-audio'
  | 'stories'
  | 'observability-stats'
  | 'open-finance'
  | 'recipes'
  | 'book-publishing'
  | 'weekly-digest';

export function resolveDesiredWorkerUiPluginKeys(
  enabledServerPlugins: readonly string[] | null
): readonly WorkerUiPluginKey[] {
  const hasServerPlugin = (id: string): boolean =>
    enabledServerPlugins === null || enabledServerPlugins.includes(id);

  const keys: WorkerUiPluginKey[] = ['narrative-audio', 'stories'];
  if (hasServerPlugin('kinloom-observability-stats') || hasServerPlugin('kinloom-page-visit-stats')) {
    keys.push('observability-stats');
  }
  if (hasServerPlugin('kinloom-open-finance')) {
    keys.push('open-finance');
  }
  if (hasServerPlugin('kinloom-recipes')) {
    keys.push('recipes');
  }
  if (hasServerPlugin('kinloom-book-publishing')) {
    keys.push('book-publishing');
  }
  if (hasServerPlugin('kinloom-weekly-digest')) {
    keys.push('weekly-digest');
  }
  return keys;
}

function importWorkerUiPluginByKey(key: WorkerUiPluginKey): Promise<KinloomUiPlugin> {
  switch (key) {
    case 'narrative-audio':
      return import('@kinloom/ui/plugins/narrativeAudioPlugin').then((mod) =>
        mod.createNarrativeAudioPlugin()
      );
    case 'stories':
      return import('@kinloom/ui/plugins/storiesPlugin').then((mod) => mod.createStoriesUiPlugin());
    case 'observability-stats':
      return import('@kinloom/ui/plugins/observabilityStatsPlugin').then((mod) =>
        mod.createObservabilityStatsPlugin()
      );
    case 'open-finance':
      return import('@kinloom/ui/plugins/openFinancePlugin').then((mod) => mod.createOpenFinancePlugin());
    case 'recipes':
      return import('@kinloom/ui/plugins/recipesPlugin').then((mod) => mod.createRecipesUiPlugin());
    case 'book-publishing':
      return import('@kinloom/ui/plugins/bookPublishingPlugin').then((mod) =>
        mod.createBookPublishingPlugin()
      );
    case 'weekly-digest':
      return import('@kinloom/ui/plugins/weeklyDigestPlugin').then((mod) => mod.createWeeklyDigestPlugin());
    default: {
      const _exhaustive: never = key;
      return _exhaustive;
    }
  }
}

export async function loadUiPlugins(
  enabledServerPlugins: readonly string[] | null,
  cache?: Map<WorkerUiPluginKey, KinloomUiPlugin>,
  loader: (key: WorkerUiPluginKey) => Promise<KinloomUiPlugin> = importWorkerUiPluginByKey
): Promise<readonly KinloomUiPlugin[]> {
  const keys = resolveDesiredWorkerUiPluginKeys(enabledServerPlugins);
  return Promise.all(
    keys.map(async (key) => {
      const existing = cache?.get(key);
      if (existing) {
        return existing;
      }
      const created = await loader(key);
      cache?.set(key, created);
      return created;
    })
  );
}

function samePluginList(prev: readonly KinloomUiPlugin[], next: readonly KinloomUiPlugin[]): boolean {
  return prev.length === next.length && prev.every((plugin, index) => plugin === next[index]);
}

export const WorkerSpaRoot: React.FC<{
  readonly initialEnvelope: BootstrapEnvelope;
  readonly initialPlugins: readonly KinloomUiPlugin[];
  readonly bootstrapPromise?: Promise<BootstrapEnvelope> | undefined;
  readonly fetchImpl?: typeof fetch;
  readonly initialEntries?: string[];
}> = ({ initialEnvelope, initialPlugins, bootstrapPromise, fetchImpl, initialEntries }) => {
  const [envelope, setEnvelope] = useState<BootstrapEnvelope>(initialEnvelope);
  const [bootstrapSettled, setBootstrapSettled] = useState<boolean>(bootstrapPromise === undefined);
  const [uiPlugins, setUiPlugins] = useState<readonly KinloomUiPlugin[]>(initialPlugins);
  const pluginCacheRef = useRef<Map<WorkerUiPluginKey, KinloomUiPlugin>>(new Map());
  const authenticatedRef = useRef<boolean>(initialEnvelope.authenticated);
  authenticatedRef.current = envelope.authenticated;
  const initialCapabilitiesRef = useRef(initialEnvelope.authState?.capabilities);
  const bootstrapPromiseRef = useRef<Promise<BootstrapEnvelope> | null>(bootstrapPromise ?? null);

  useEffect(() => {
    if (!bootstrapPromise) {
      return undefined;
    }
    let cancelled = false;
    void bootstrapPromise
      .then((resolved) => {
        if (cancelled) {
          return;
        }
        initialCapabilitiesRef.current = resolved.authState?.capabilities;
        authenticatedRef.current = resolved.authenticated;
        setEnvelope(resolved);
        setBootstrapSettled(true);
      })
      .catch(() => {
        if (!cancelled) {
          setBootstrapSettled(true);
        }
      });
    return (): void => {
      cancelled = true;
    };
  }, [bootstrapPromise]);

  useEffect(() => {
    if (envelope.siteConfig.site.title) {
      document.title = envelope.siteConfig.site.title;
    }
  }, [envelope.siteConfig.site.title]);

  useEffect(() => {
    if (initialPlugins.length > 0 || !bootstrapSettled) {
      return undefined;
    }
    let cancelled = false;
    void loadUiPlugins(envelope.enabledServerPlugins, pluginCacheRef.current)
      .then((loaded) => {
        if (!cancelled) {
          setUiPlugins((prev) => (samePluginList(prev, loaded) ? prev : loaded));
        }
      })
      .catch(() => undefined);
    return (): void => {
      cancelled = true;
    };
  }, [envelope.enabledServerPlugins, initialPlugins.length, bootstrapSettled]);

  const dataSource = useMemo<ArchiveDataSource>(() => {
    const resolvedFetch: typeof fetch = fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    const httpDs = createHttpWikiDataSource({
      apiBaseUrl: '',
      assetBaseUrl: '/',
      initialCapabilities: initialCapabilitiesRef.current,
      fetchImpl: resolvedFetch,
    });

    const originalGetSession = httpDs.getSession.bind(httpDs);
    return Object.assign(Object.create(Object.getPrototypeOf(httpDs)), httpDs, {
      async getSession(options?: { signal?: AbortSignal }) {
        const pendingBootstrap = bootstrapPromiseRef.current;
        if (pendingBootstrap) {
          bootstrapPromiseRef.current = null;
          try {
            const boot = await pendingBootstrap;
            if (boot.authState) {
              return boot.authState;
            }
          } catch {
            // Fall through to live /api/session request if bootstrap fails.
          }
        }
        const sessionInfo = await originalGetSession(options);
        if (!authenticatedRef.current && sessionInfo.session.principal_kind !== 'anonymous') {
          const refreshed = await fetchRuntimeBootstrap(resolvedFetch);
          const refreshedPlugins = await loadUiPlugins(
            refreshed.enabledServerPlugins,
            pluginCacheRef.current
          );
          authenticatedRef.current = refreshed.authenticated;
          setUiPlugins((prev) => (samePluginList(prev, refreshedPlugins) ? prev : refreshedPlugins));
          setEnvelope(refreshed);
        } else if (authenticatedRef.current && sessionInfo.session.principal_kind === 'anonymous') {
          authenticatedRef.current = false;
        }
        return sessionInfo;
      },
    }) as ArchiveDataSource;
  }, [fetchImpl]);

  return (
    <KinloomApp
      siteConfig={envelope.siteConfig}
      dataSource={dataSource}
      plugins={uiPlugins}
      baseUrl="/"
      initialAuthState={envelope.authState}
      initialPronunciations={envelope.pronunciations}
      initialOnboarding={envelope.onboarding}
      {...(initialEntries ? { initialEntries } : {})}
    />
  );
};

function bootstrap(): void {
  installGlobalErrorHandlers();
  const rootElement = document.querySelector('#root');
  if (!rootElement) {
    throw new Error('Root element #root not found');
  }
  // Start /api/bootstrap and mount React immediately in parallel so UI shell hydration
  // and IndexedDB bundle cache reads overlap the bootstrap network round-trip.
  const bootstrapPromise = fetchRuntimeBootstrap();
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <WorkerSpaRoot
        initialEnvelope={buildFallbackEnvelope()}
        initialPlugins={[]}
        bootstrapPromise={bootstrapPromise}
      />
    </React.StrictMode>
  );
}

if (typeof document !== 'undefined' && document.querySelector('#root')) {
  bootstrap();
}
