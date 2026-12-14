// Side-effect CSS import for Kinloom archival styles and design tokens.
import '@kinloom/ui/styles/archival.css';
import type { ArchiveDataSource } from '@kinloom/core';
import type { KinloomUiPlugin } from '@kinloom/ui';
import { createStaticArchiveDataSource, installGlobalErrorHandlers, KinloomApp } from '@kinloom/ui';
import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { demoSiteConfig } from './generated/siteConfig.js';

declare const __DEMO_HAS_STATIC_BOOK__: boolean | undefined;

const EMPTY_PLUGINS: readonly KinloomUiPlugin[] = [];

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

interface DemoPluginConfig {
  readonly backendMode: BackendMode;
  readonly baseUrl: string;
  readonly hasStaticBook: boolean;
  readonly demoPluginEnabled: boolean;
  readonly recipesPluginEnabled: boolean;
  readonly allPluginsEnabled: boolean;
}

interface PluginLoadBatchResult {
  readonly plugins: readonly KinloomUiPlugin[];
  readonly errors: readonly unknown[];
}

function hasFlag(metaName: string, envName: string, expected = 'true'): boolean {
  const meta = document.querySelector<HTMLMetaElement>(`meta[name="${metaName}"]`);
  return meta?.content === expected || readEnvFlag(envName) === expected;
}

const loadBookPublishing = () => import('@kinloom/ui/plugins/bookPublishingPlugin');
const loadRecipes = () => import('@kinloom/ui/plugins/recipesPlugin');

function buildDemoPluginTasks(config: DemoPluginConfig): Array<Promise<KinloomUiPlugin>> {
  const tasks: Array<Promise<KinloomUiPlugin>> = [
    import('@kinloom/ui/plugins/narrativeAudioPlugin').then((m) => m.createNarrativeAudioPlugin()),
  ];
  if (config.backendMode === 'static' && !config.allPluginsEnabled && config.hasStaticBook) {
    tasks.push(
      loadBookPublishing().then((m) =>
        m.createBookPublishingPlugin({
          client: m.createStaticBookPublishingClient({ baseUrl: config.baseUrl }),
        })
      )
    );
  }
  if (config.demoPluginEnabled) {
    tasks.push(import('./demoStoryPlugin.js').then((m) => m.demoStoryPlugin));
  }
  if (config.allPluginsEnabled) {
    tasks.push(
      import('@kinloom/ui/plugins/observabilityStatsPlugin').then((m) => m.createObservabilityStatsPlugin()),
      import('@kinloom/ui/plugins/openFinancePlugin').then((m) => m.createOpenFinancePlugin()),
      loadRecipes().then((m) => m.createRecipesUiPlugin()),
      loadBookPublishing().then((m) => m.createBookPublishingPlugin()),
      import('@kinloom/ui/plugins/webMcpPlugin').then((m) => m.createWebMcpPlugin({ enabled: true }))
    );
  } else if (config.recipesPluginEnabled) {
    tasks.push(loadRecipes().then((m) => m.createRecipesUiPlugin()));
  }
  return tasks;
}

async function loadDemoPlugins(config: DemoPluginConfig): Promise<PluginLoadBatchResult> {
  const results = await Promise.allSettled(buildDemoPluginTasks(config));
  const plugins: KinloomUiPlugin[] = [];
  const errors: unknown[] = [];
  for (const result of results) {
    if (result.status === 'fulfilled') {
      plugins.push(result.value);
    } else {
      errors.push(result.reason);
    }
  }
  return { plugins, errors };
}

function reportDeferredPluginError(error: unknown): void {
  if (typeof globalThis.reportError === 'function') {
    globalThis.reportError(error);
  } else if (typeof window !== 'undefined' && typeof ErrorEvent === 'function') {
    window.dispatchEvent(
      new ErrorEvent('error', { error, message: error instanceof Error ? error.message : String(error) })
    );
  }
}

interface DemoAppProps {
  readonly dataSource: ArchiveDataSource;
  readonly pluginConfig: DemoPluginConfig;
  readonly initialPluginsPromise?: Promise<PluginLoadBatchResult> | undefined;
}

const DemoApp: React.FC<DemoAppProps> = ({ dataSource, pluginConfig, initialPluginsPromise }) => {
  const [plugins, setPlugins] = useState<readonly KinloomUiPlugin[]>(EMPTY_PLUGINS);
  const [pluginsPending, setPluginsPending] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void (initialPluginsPromise ?? loadDemoPlugins(pluginConfig)).then(
      ({ plugins: loadedPlugins, errors }) => {
        if (cancelled) {
          return;
        }
        setPlugins(loadedPlugins);
        setPluginsPending(false);
        for (const error of errors) {
          reportDeferredPluginError(error);
        }
      },
      (error: unknown) => {
        if (cancelled) {
          return;
        }
        setPluginsPending(false);
        reportDeferredPluginError(error);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [initialPluginsPromise, pluginConfig]);

  return (
    <KinloomApp
      siteConfig={demoSiteConfig}
      dataSource={dataSource}
      plugins={plugins}
      pluginsPending={pluginsPending}
      baseUrl={pluginConfig.baseUrl}
    />
  );
};

function mountDemoApp(
  container: Element,
  dataSource: ArchiveDataSource,
  pluginConfig: DemoPluginConfig,
  initialPluginsPromise?: Promise<PluginLoadBatchResult>
): void {
  ReactDOM.createRoot(container).render(
    <React.StrictMode>
      <DemoApp
        dataSource={dataSource}
        pluginConfig={pluginConfig}
        initialPluginsPromise={initialPluginsPromise}
      />
    </React.StrictMode>
  );
}

function bootstrap(container: Element): void {
  const backendMode: BackendMode = hasFlag('kinloom-backend', 'VITE_KINLOOM_BACKEND', 'http')
    ? 'http'
    : 'static';
  const pluginConfig: DemoPluginConfig = {
    backendMode,
    baseUrl: import.meta.env.BASE_URL,
    hasStaticBook: typeof __DEMO_HAS_STATIC_BOOK__ === 'boolean' && __DEMO_HAS_STATIC_BOOK__,
    demoPluginEnabled: hasFlag('kinloom-demo-plugin', 'VITE_KINLOOM_DEMO_PLUGIN'),
    recipesPluginEnabled: hasFlag('kinloom-recipes-plugin', 'VITE_KINLOOM_RECIPES_PLUGIN'),
    allPluginsEnabled: hasFlag('kinloom-all-plugins', 'VITE_KINLOOM_ALL_PLUGINS'),
  };

  if (backendMode === 'static') {
    const dataSource = createStaticArchiveDataSource(pluginConfig.baseUrl, (input, init) =>
      globalThis.fetch(input, init)
    );
    mountDemoApp(container, dataSource, pluginConfig);
    return;
  }

  const pluginsPromise = loadDemoPlugins(pluginConfig);
  void import('@kinloom/ui/adapters/httpWikiDataSource').then((mod) => {
    const dataSource = mod.createHttpWikiDataSource({
      apiBaseUrl: '',
      assetBaseUrl: pluginConfig.baseUrl,
      fetchImpl: (input, init) => globalThis.fetch(input, init),
    });
    mountDemoApp(container, dataSource, pluginConfig, pluginsPromise);
  });
}

bootstrap(rootElement);
