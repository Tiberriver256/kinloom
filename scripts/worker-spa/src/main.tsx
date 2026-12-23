import '@kinloom/ui/styles/archival.css';
import {
  type ArchiveDataSource,
  type KinloomSiteConfig,
  type OnboardingSessionResponse,
  type Pronunciation,
  parseKinloomConfig,
} from '@kinloom/core';
import {
  createNarrativeAudioPlugin,
  createStoriesUiPlugin,
  type InitialAuthState,
  installGlobalErrorHandlers,
  KinloomApp,
  type KinloomUiPlugin,
} from '@kinloom/ui';
import {
  createHttpWikiDataSource,
  parseOnboardingSessionResponse,
  parsePronunciationLexiconResponse,
  parseSessionResponse,
} from '@kinloom/ui/adapters/httpWikiDataSource';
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

export async function fetchRuntimeBootstrap(
  fetchImpl: typeof fetch = (input, init) => globalThis.fetch(input, init)
): Promise<BootstrapEnvelope> {
  const init: RequestInit = {
    credentials: 'same-origin',
    headers: {
      accept: 'application/json',
    },
  };
  try {
    let res = await fetchImpl('/api/bootstrap', init);
    if (res.status === 404 || res.status >= 500) {
      res = await fetchImpl('/api/site-config', init);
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

async function loadUiPlugins(
  enabledServerPlugins: readonly string[] | null
): Promise<readonly KinloomUiPlugin[]> {
  const plugins: KinloomUiPlugin[] = [createNarrativeAudioPlugin(), createStoriesUiPlugin()];
  const hasServerPlugin = (id: string): boolean =>
    enabledServerPlugins === null || enabledServerPlugins.includes(id);

  const pendingLoads: Array<Promise<KinloomUiPlugin>> = [];
  if (hasServerPlugin('kinloom-observability-stats') || hasServerPlugin('kinloom-page-visit-stats')) {
    pendingLoads.push(
      import('@kinloom/ui/plugins/observabilityStatsPlugin').then((mod) =>
        mod.createObservabilityStatsPlugin()
      )
    );
  }
  if (hasServerPlugin('kinloom-open-finance')) {
    pendingLoads.push(
      import('@kinloom/ui/plugins/openFinancePlugin').then((mod) => mod.createOpenFinancePlugin())
    );
  }
  if (hasServerPlugin('kinloom-recipes')) {
    pendingLoads.push(import('@kinloom/ui/plugins/recipesPlugin').then((mod) => mod.createRecipesUiPlugin()));
  }
  if (hasServerPlugin('kinloom-book-publishing')) {
    pendingLoads.push(
      import('@kinloom/ui/plugins/bookPublishingPlugin').then((mod) => mod.createBookPublishingPlugin())
    );
  }
  if (hasServerPlugin('kinloom-weekly-digest')) {
    pendingLoads.push(
      import('@kinloom/ui/plugins/weeklyDigestPlugin').then((mod) => mod.createWeeklyDigestPlugin())
    );
  }

  if (pendingLoads.length > 0) {
    plugins.push(...(await Promise.all(pendingLoads)));
  }
  return plugins;
}

export const WorkerSpaRoot: React.FC<{
  readonly initialEnvelope: BootstrapEnvelope;
  readonly initialPlugins: readonly KinloomUiPlugin[];
  readonly fetchImpl?: typeof fetch;
  readonly initialEntries?: string[];
}> = ({ initialEnvelope, initialPlugins, fetchImpl, initialEntries }) => {
  const [envelope, setEnvelope] = useState<BootstrapEnvelope>(initialEnvelope);
  const [uiPlugins, setUiPlugins] = useState<readonly KinloomUiPlugin[]>(initialPlugins);
  const authenticatedRef = useRef<boolean>(initialEnvelope.authenticated);
  authenticatedRef.current = envelope.authenticated;
  const initialCapabilitiesRef = useRef(initialEnvelope.authState?.capabilities);

  useEffect(() => {
    if (envelope.siteConfig.site.title) {
      document.title = envelope.siteConfig.site.title;
    }
  }, [envelope.siteConfig.site.title]);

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
        const sessionInfo = await originalGetSession(options);
        if (!authenticatedRef.current && sessionInfo.session.principal_kind !== 'anonymous') {
          const refreshed = await fetchRuntimeBootstrap(resolvedFetch);
          const refreshedPlugins = await loadUiPlugins(refreshed.enabledServerPlugins);
          authenticatedRef.current = refreshed.authenticated;
          setUiPlugins(refreshedPlugins);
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

async function bootstrap(): Promise<void> {
  installGlobalErrorHandlers();
  const rootElement = document.querySelector('#root');
  if (!rootElement) {
    throw new Error('Root element #root not found');
  }
  const initialEnvelope = await fetchRuntimeBootstrap();
  const initialPlugins = await loadUiPlugins(initialEnvelope.enabledServerPlugins);
  if (initialEnvelope.siteConfig.site.title) {
    document.title = initialEnvelope.siteConfig.site.title;
  }
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <WorkerSpaRoot initialEnvelope={initialEnvelope} initialPlugins={initialPlugins} />
    </React.StrictMode>
  );
}

if (typeof document !== 'undefined' && document.querySelector('#root')) {
  void bootstrap();
}
