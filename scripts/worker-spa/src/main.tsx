import '@kinloom/ui/styles/archival.css';
import { type ArchiveDataSource, type KinloomSiteConfig, parseKinloomConfig } from '@kinloom/core';
import {
  createNarrativeAudioPlugin,
  createStoriesUiPlugin,
  installGlobalErrorHandlers,
  KinloomApp,
  type KinloomUiPlugin,
} from '@kinloom/ui';
import { createHttpWikiDataSource } from '@kinloom/ui/adapters/httpWikiDataSource';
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

  if (pendingLoads.length > 0) {
    plugins.push(...(await Promise.all(pendingLoads)));
  }
  return plugins;
}

const WorkerSpaRoot: React.FC<{
  readonly initialEnvelope: SiteConfigEnvelope;
  readonly initialPlugins: readonly KinloomUiPlugin[];
}> = ({ initialEnvelope, initialPlugins }) => {
  const [envelope, setEnvelope] = useState<SiteConfigEnvelope>(initialEnvelope);
  const [uiPlugins, setUiPlugins] = useState<readonly KinloomUiPlugin[]>(initialPlugins);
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
          const refreshedPlugins = await loadUiPlugins(refreshed.enabledServerPlugins);
          authenticatedRef.current = refreshed.authenticated;
          setUiPlugins(refreshedPlugins);
          setEnvelope(refreshed);
        }
        return sessionInfo;
      },
    }) as ArchiveDataSource;
  }, []);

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

void bootstrap();
