import '@kinloom/ui/styles/archival.css';
import { type ArchiveDataSource, type KinloomSiteConfig, parseKinloomConfig } from '@kinloom/core';
import {
  createBookPublishingPlugin,
  createHttpWikiDataSource,
  createNarrativeAudioPlugin,
  createObservabilityStatsPlugin,
  createOpenFinancePlugin,
  createRecipesUiPlugin,
  createStoriesUiPlugin,
  installGlobalErrorHandlers,
  KinloomApp,
  type KinloomUiPlugin,
} from '@kinloom/ui';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom/client';

interface SiteConfigEnvelope {
  readonly siteConfig: KinloomSiteConfig;
  readonly authenticated: boolean;
  readonly enabledServerPlugins: readonly string[] | null;
}

interface RawSiteConfigResponse {
  readonly siteConfig?: unknown;
  readonly authenticated?: unknown;
  readonly enabledServerPlugins?: unknown;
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

function isRawSiteConfigResponse(value: unknown): value is RawSiteConfigResponse {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function fetchRuntimeSiteConfig(): Promise<SiteConfigEnvelope> {
  try {
    const res = await globalThis.fetch('/api/site-config', {
      credentials: 'same-origin',
      headers: {
        accept: 'application/json',
      },
    });
    if (!res.ok) {
      return {
        siteConfig: buildFallbackSiteConfig(),
        authenticated: false,
        enabledServerPlugins: null,
      };
    }
    const raw: unknown = await res.json();
    if (!isRawSiteConfigResponse(raw) || raw.siteConfig === undefined) {
      return {
        siteConfig: buildFallbackSiteConfig(),
        authenticated: false,
        enabledServerPlugins: null,
      };
    }
    const siteConfig = parseKinloomConfig(raw.siteConfig);
    const authenticated = Boolean(raw.authenticated);
    const enabledServerPlugins = Array.isArray(raw.enabledServerPlugins)
      ? raw.enabledServerPlugins.filter((id): id is string => typeof id === 'string')
      : null;
    return {
      siteConfig,
      authenticated,
      enabledServerPlugins,
    };
  } catch {
    return {
      siteConfig: buildFallbackSiteConfig(),
      authenticated: false,
      enabledServerPlugins: null,
    };
  }
}

function buildUiPlugins(enabledServerPlugins: readonly string[] | null): readonly KinloomUiPlugin[] {
  const plugins: KinloomUiPlugin[] = [createNarrativeAudioPlugin(), createStoriesUiPlugin()];
  const hasServerPlugin = (id: string): boolean =>
    enabledServerPlugins === null || enabledServerPlugins.includes(id);

  if (hasServerPlugin('kinloom-observability-stats') || hasServerPlugin('kinloom-page-visit-stats')) {
    plugins.push(createObservabilityStatsPlugin());
  }
  if (hasServerPlugin('kinloom-open-finance')) {
    plugins.push(createOpenFinancePlugin());
  }
  if (hasServerPlugin('kinloom-recipes')) {
    plugins.push(createRecipesUiPlugin());
  }
  if (hasServerPlugin('kinloom-book-publishing')) {
    plugins.push(createBookPublishingPlugin());
  }
  return plugins;
}

const WorkerSpaRoot: React.FC<{ readonly initialEnvelope: SiteConfigEnvelope }> = ({ initialEnvelope }) => {
  const [envelope, setEnvelope] = useState<SiteConfigEnvelope>(initialEnvelope);
  const authenticatedRef = useRef<boolean>(initialEnvelope.authenticated);
  authenticatedRef.current = envelope.authenticated;

  useEffect(() => {
    if (envelope.siteConfig.site.title) {
      document.title = envelope.siteConfig.site.title;
    }
  }, [envelope.siteConfig.site.title]);

  const dataSource = useMemo<ArchiveDataSource>(() => {
    const httpDs = createHttpWikiDataSource({
      apiBaseUrl: '',
      assetBaseUrl: '/',
      fetchImpl: (input, init) => globalThis.fetch(input, init),
    });

    const originalGetSession = httpDs.getSession.bind(httpDs);
    return Object.assign(Object.create(Object.getPrototypeOf(httpDs)), httpDs, {
      async getSession(options?: { signal?: AbortSignal }) {
        const sessionInfo = await originalGetSession(options);
        if (!authenticatedRef.current && sessionInfo.session.principal_kind !== 'anonymous') {
          const refreshed = await fetchRuntimeSiteConfig();
          authenticatedRef.current = refreshed.authenticated;
          setEnvelope(refreshed);
        }
        return sessionInfo;
      },
    }) as ArchiveDataSource;
  }, []);

  const uiPlugins = useMemo(
    () => buildUiPlugins(envelope.enabledServerPlugins),
    [envelope.enabledServerPlugins]
  );

  return (
    <KinloomApp siteConfig={envelope.siteConfig} dataSource={dataSource} plugins={uiPlugins} baseUrl="/" />
  );
};

async function bootstrap(): Promise<void> {
  installGlobalErrorHandlers();
  const rootElement = document.querySelector('#root');
  if (!rootElement) {
    throw new Error('Root element #root not found');
  }
  const initialEnvelope = await fetchRuntimeSiteConfig();
  if (initialEnvelope.siteConfig.site.title) {
    document.title = initialEnvelope.siteConfig.site.title;
  }
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <WorkerSpaRoot initialEnvelope={initialEnvelope} />
    </React.StrictMode>
  );
}

void bootstrap();
