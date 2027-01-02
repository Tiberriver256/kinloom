// Side-effect CSS import for Kinloom archival styles and design tokens.
import '@kinloom/ui/styles/archival.css';
import type { KinloomAppProps, KinloomUiPlugin } from '@kinloom/ui/app';
import { createStaticArchiveDataSource, installGlobalErrorHandlers, KinloomApp } from '@kinloom/ui/app';
import React, { useEffect, useMemo, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { demoSiteConfig } from './generated/siteConfig.js';

declare const __DEMO_HAS_STATIC_BOOK__: boolean | undefined;

function readEnvFlag(name: string): string | undefined {
  const env = import.meta.env as Record<string, string | undefined>;
  return env[name];
}

function resolveTelemetryEndpoint(): string | undefined {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="kinloom-telemetry-endpoint"]');
  const configured = meta?.content?.trim() || readEnvFlag('VITE_KINLOOM_TELEMETRY_ENDPOINT')?.trim();
  return configured || undefined;
}

const telemetryEndpoint = resolveTelemetryEndpoint();
installGlobalErrorHandlers(telemetryEndpoint ? { endpoint: telemetryEndpoint } : undefined);

const rootElement = document.querySelector('#root');
if (!rootElement) {
  throw new Error('Root element #root not found');
}

type BackendMode = 'static' | 'http';

function resolveBackendMode(): BackendMode {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="kinloom-backend"]');
  if (meta?.content === 'http' || readEnvFlag('VITE_KINLOOM_BACKEND') === 'http') {
    return 'http';
  }
  return 'static';
}

function isDemoPluginEnabled(): boolean {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="kinloom-demo-plugin"]');
  return meta?.content === 'true' || readEnvFlag('VITE_KINLOOM_DEMO_PLUGIN') === 'true';
}

function isRecipesPluginEnabled(): boolean {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="kinloom-recipes-plugin"]');
  return meta?.content === 'true' || readEnvFlag('VITE_KINLOOM_RECIPES_PLUGIN') === 'true';
}

function isAllPluginsEnabled(): boolean {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="kinloom-all-plugins"]');
  return meta?.content === 'true' || readEnvFlag('VITE_KINLOOM_ALL_PLUGINS') === 'true';
}

const EMPTY_PLUGINS: KinloomUiPlugin[] = [];

async function loadDemoPlugins(backendMode: BackendMode): Promise<KinloomUiPlugin[]> {
  const hasStaticBook = typeof __DEMO_HAS_STATIC_BOOK__ === 'boolean' && __DEMO_HAS_STATIC_BOOK__;
  const tasks: Array<Promise<KinloomUiPlugin | KinloomUiPlugin[]>> = [
    import('@kinloom/ui/plugins/narrativeAudioPlugin').then((mod) => mod.createNarrativeAudioPlugin()),
  ];
  if (backendMode === 'static' && !isAllPluginsEnabled() && hasStaticBook) {
    tasks.push(
      import('@kinloom/ui/plugins/bookPublishingPlugin').then(
        ({ createBookPublishingPlugin, createStaticBookPublishingClient }) =>
          createBookPublishingPlugin({
            client: createStaticBookPublishingClient({ baseUrl: import.meta.env.BASE_URL }),
          })
      )
    );
  }
  if (isDemoPluginEnabled()) {
    tasks.push(import('./demoStoryPlugin.js').then((mod) => mod.demoStoryPlugin));
  }
  if (isAllPluginsEnabled()) {
    tasks.push(import('./loadAllPlugins.js').then(({ loadAllDemoPlugins }) => loadAllDemoPlugins()));
  } else if (isRecipesPluginEnabled()) {
    tasks.push(import('@kinloom/ui/plugins/recipesPlugin').then((mod) => mod.createRecipesUiPlugin()));
  }
  const loaded = await Promise.all(tasks);
  return loaded.flat();
}

const DemoBootstrapApp: React.FC = () => {
  const backendMode = useMemo(() => resolveBackendMode(), []);
  const staticDataSource = useMemo<KinloomAppProps['dataSource'] | null>(
    () =>
      backendMode === 'static'
        ? createStaticArchiveDataSource(import.meta.env.BASE_URL, (input, init) =>
            globalThis.fetch(input, init)
          )
        : null,
    [backendMode]
  );
  const [httpDataSource, setHttpDataSource] = useState<KinloomAppProps['dataSource'] | null>(null);
  const [plugins, setPlugins] = useState<KinloomUiPlugin[]>(EMPTY_PLUGINS);

  useEffect(() => {
    let cancelled = false;
    if (backendMode === 'http') {
      void import('@kinloom/ui/adapters/httpWikiDataSource')
        .then((mod) => {
          if (cancelled) {
            return;
          }
          setHttpDataSource(
            mod.createHttpWikiDataSource({
              apiBaseUrl: '',
              assetBaseUrl: import.meta.env.BASE_URL,
              fetchImpl: (input, init) => globalThis.fetch(input, init),
            })
          );
        })
        .catch(() => {});
    }
    void loadDemoPlugins(backendMode)
      .then((resolved) => {
        if (!cancelled) {
          setPlugins(resolved);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [backendMode]);

  const dataSource = staticDataSource ?? httpDataSource;
  if (!dataSource) {
    return null;
  }

  return (
    <KinloomApp
      siteConfig={demoSiteConfig}
      dataSource={dataSource}
      plugins={plugins}
      baseUrl={import.meta.env.BASE_URL}
    />
  );
};

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <DemoBootstrapApp />
  </React.StrictMode>
);
