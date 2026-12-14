// Side-effect CSS import for Kinloom archival styles and design tokens.
import '@kinloom/ui/styles/archival.css';
import type { ArchiveDataSource } from '@kinloom/core';
import type { KinloomUiPlugin } from '@kinloom/ui';
import { createStaticArchiveDataSource, installGlobalErrorHandlers, KinloomApp } from '@kinloom/ui';
import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { demoSiteConfig } from './generated/siteConfig.js';
import type { BackendMode, DemoPluginConfig, PluginLoadBatchResult } from './loadDemoPlugins.js';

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

function hasFlag(metaName: string, envName: string, expected = 'true'): boolean {
  const meta = document.querySelector<HTMLMetaElement>(`meta[name="${metaName}"]`);
  return meta?.content === expected || readEnvFlag(envName) === expected;
}

function loadDemoPlugins(config: DemoPluginConfig): Promise<PluginLoadBatchResult> {
  return import('./loadDemoPlugins.js').then((m) => m.loadDemoPlugins(config));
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
