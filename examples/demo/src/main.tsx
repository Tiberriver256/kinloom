// Side-effect CSS import for Kinloom archival styles and design tokens.
import '@kinloom/ui/styles/archival.css';
import type { ArchiveDataSource } from '@kinloom/core';
import type { KinloomUiPlugin } from '@kinloom/ui';
import { createStaticArchiveDataSource, installGlobalErrorHandlers, KinloomApp } from '@kinloom/ui';
import React, { useEffect, useState } from 'react';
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

const DemoAppRoot: React.FC<{
  readonly dataSource: ArchiveDataSource;
  readonly initialPlugins: readonly KinloomUiPlugin[];
}> = ({ dataSource, initialPlugins }) => {
  const [plugins, setPlugins] = useState<readonly KinloomUiPlugin[]>(initialPlugins);

  useEffect(() => {
    let cancelled = false;
    void import('@kinloom/ui/plugins/narrativeAudioPlugin').then((mod) => {
      if (cancelled) {
        return;
      }
      const audioPlugin = mod.createNarrativeAudioPlugin();
      setPlugins((prev) =>
        prev.some((plugin) => plugin.id === audioPlugin.id) ? prev : [...prev, audioPlugin]
      );
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <KinloomApp
      siteConfig={demoSiteConfig}
      dataSource={dataSource}
      plugins={plugins}
      baseUrl={import.meta.env.BASE_URL}
    />
  );
};

async function bootstrap(container: Element): Promise<void> {
  const backendMode = resolveBackendMode();

  const dataSource: ArchiveDataSource =
    backendMode === 'http'
      ? (await import('@kinloom/ui/adapters/httpWikiDataSource')).createHttpWikiDataSource({
          apiBaseUrl: '',
          assetBaseUrl: import.meta.env.BASE_URL,
          fetchImpl: (input, init) => globalThis.fetch(input, init),
        })
      : createStaticArchiveDataSource(import.meta.env.BASE_URL, (input, init) =>
          globalThis.fetch(input, init)
        );

  const hasStaticBook = typeof __DEMO_HAS_STATIC_BOOK__ === 'boolean' && __DEMO_HAS_STATIC_BOOK__;
  const plugins: KinloomUiPlugin[] = [];
  if (backendMode === 'static' && !isAllPluginsEnabled() && hasStaticBook) {
    const { createBookPublishingPlugin, createStaticBookPublishingClient } = await import(
      '@kinloom/ui/plugins/bookPublishingPlugin'
    );
    plugins.push(
      createBookPublishingPlugin({
        client: createStaticBookPublishingClient({ baseUrl: import.meta.env.BASE_URL }),
      })
    );
  }
  if (isDemoPluginEnabled()) {
    plugins.push((await import('./demoStoryPlugin.js')).demoStoryPlugin);
  }
  if (isAllPluginsEnabled()) {
    const [obsMod, financeMod, recipesMod, bookMod, webMcpMod] = await Promise.all([
      import('@kinloom/ui/plugins/observabilityStatsPlugin'),
      import('@kinloom/ui/plugins/openFinancePlugin'),
      import('@kinloom/ui/plugins/recipesPlugin'),
      import('@kinloom/ui/plugins/bookPublishingPlugin'),
      import('@kinloom/ui/plugins/webMcpPlugin'),
    ]);
    plugins.push(
      obsMod.createObservabilityStatsPlugin(),
      financeMod.createOpenFinancePlugin(),
      recipesMod.createRecipesUiPlugin(),
      bookMod.createBookPublishingPlugin(),
      webMcpMod.createWebMcpPlugin({ enabled: true })
    );
  } else if (isRecipesPluginEnabled()) {
    plugins.push((await import('@kinloom/ui/plugins/recipesPlugin')).createRecipesUiPlugin());
  }

  ReactDOM.createRoot(container).render(
    <React.StrictMode>
      <DemoAppRoot dataSource={dataSource} initialPlugins={plugins} />
    </React.StrictMode>
  );
}

void bootstrap(rootElement);
