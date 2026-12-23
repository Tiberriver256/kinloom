import {
  BOOK_TYPST_ENGINE_VERSION,
  type KinloomServerPluginReadonlySettingsContext,
  type KinloomServerPluginStatusContext,
  type KinloomServerPluginVersionUpdatedEvent,
} from '@kinloom/core';
import type {
  KinloomServerPlugin,
  KinloomServerPorts,
  PluginOgResolveContext,
} from '../../http/pluginLifecycle.js';
import { KINLOOM_SERVER_VERSION } from '../../version.js';
import { loadArchiveBundleForBook } from './archiveReadiness.js';
import { createBookBackendControlPlaneRoutes, resolveCachedBookContentHash } from './backendControlPlane.js';
import { createBookPublishingHttpRoutes } from './httpRoutes.js';
import { BOOK_PUBLISHING_DATABASE_NAMESPACE, BOOK_PUBLISHING_PLUGIN_MIGRATIONS } from './jobsStore.js';
import { resolveBookPublishingOgContent } from './ogResolver.js';
import {
  applySettingsValuesToConfig,
  buildBookPublishingSettingsSchema,
  getBookPublishingReadonlySettings,
  getBookPublishingStatus,
} from './pluginSettings.js';
import {
  BOOK_PUBLISHING_MEDIA_ROUTE,
  type BookPublishingRuntimeConfig,
  type BookPublishingServerPluginOptions,
  createBookPublishingRuntimeContext,
} from './runtimeContext.js';
import { SqlBookPublishingStateStore } from './stateStore.js';
import { BOOK_PUBLISHING_PLUGIN_ID } from './types.js';

export {
  BOOK_PUBLISHING_MEDIA_ROUTE,
  type BookPublishingRuntimeConfig,
  type BookPublishingServerPluginOptions,
};

/**
 * Optional, strictly off-by-default Kinloom server plugin for archival landscape hardcover
 * book compilation, prepress PDF export, and print-on-demand fulfillment (Lulu Print API + Mock).
 */
const BOOK_PUBLISHING_SERVER_DOCS = {
  id: 'docs-book-publishing-server',
  title: 'Archival Book Publishing (Server)',
  summary:
    'Compiles print-ready family history PDFs with strict living-person privacy gating and publisher export.',
  sections: [
    {
      id: 'compilation',
      heading: 'Print-Ready PDF Compilation',
      markdown:
        'Generates archival book interiors and covers from deceased branch records, narratives, and cited sources with deterministic trim-size geometry.',
    },
    {
      id: 'privacy-gate',
      heading: 'Mandatory Living-Person Privacy Gate',
      markdown:
        'Every book compilation job runs through the privacy gate so living relatives are never included in printed or exported artifacts.',
    },
  ],
} as const;

export function createBookPublishingServerPlugin(
  options: BookPublishingServerPluginOptions = {}
): KinloomServerPlugin {
  if (options.enabled === false) {
    return {
      id: BOOK_PUBLISHING_PLUGIN_ID,
      name: 'Archival Book Publishing (disabled)',
      documentation: BOOK_PUBLISHING_SERVER_DOCS,
      version: KINLOOM_SERVER_VERSION,
      status: 'disabled',
      getStatus: () => ({ status: 'disabled', detail: 'Disabled via plugin options' }),
    };
  }

  const runtime = createBookPublishingRuntimeContext(options);
  const settingsSchema = buildBookPublishingSettingsSchema(runtime.runtimeConfig);

  const controlPlaneRoutes = createBookBackendControlPlaneRoutes({
    pluginVersion: KINLOOM_SERVER_VERSION,
    loadArchiveBundle: (ctx) => loadArchiveBundleForBook(ctx.ports as KinloomServerPorts, ctx.siteConfig),
    resolveBackend: (ctx) => runtime.resolveBookBackend(ctx.ports as KinloomServerPorts),
    resolveStateStore: (ctx) => runtime.resolveStateStore(ctx),
    resolveCiPublishToken: (ctx) => runtime.resolveCiPublishToken(ctx.ports as KinloomServerPorts),
  });

  const httpRoutes = createBookPublishingHttpRoutes(runtime);

  return {
    id: BOOK_PUBLISHING_PLUGIN_ID,
    name: 'Archival Book Publishing',
    documentation: BOOK_PUBLISHING_SERVER_DOCS,
    version: KINLOOM_SERVER_VERSION,
    status: 'active',
    databaseNamespace: BOOK_PUBLISHING_DATABASE_NAMESPACE,
    migrations: BOOK_PUBLISHING_PLUGIN_MIGRATIONS,
    settingsSchema,

    getStatus: (ctx?: KinloomServerPluginStatusContext) => getBookPublishingStatus(runtime, ctx),

    getReadonlySettings: (ctx: KinloomServerPluginReadonlySettingsContext) =>
      getBookPublishingReadonlySettings(runtime, ctx),

    onSettingsUpdated: (event) => {
      runtime.runtimeConfig = applySettingsValuesToConfig(event.values, runtime.initialConfig);
    },

    resolveOgContent: (ctx: PluginOgResolveContext) => resolveBookPublishingOgContent(runtime, ctx),

    onPluginVersionUpdated: async (event: KinloomServerPluginVersionUpdatedEvent) => {
      const serverPorts = event.ports as KinloomServerPorts;
      const backend = await runtime.resolveBookBackend(serverPorts);
      if (!backend.capabilities.supportsDeploymentSync) {
        return;
      }
      const nowIso = serverPorts.clock.nowIso();
      const stateStore = event.pluginDb
        ? new SqlBookPublishingStateStore(event.pluginDb, runtime.fallbackStateStore)
        : runtime.fallbackStateStore;
      const referenceYear = event.siteConfig.privacy.referenceYear ?? serverPorts.clock.currentYear();
      const { currentContentHash, state: existing } = await resolveCachedBookContentHash({
        repository: serverPorts.repository,
        stateStore,
        loadArchiveBundle: () => loadArchiveBundleForBook(serverPorts, event.siteConfig),
        edition: event.mode === 'private' ? 'private' : 'public',
        siteConfig: event.siteConfig,
        referenceYear,
        nowIso,
      });
      const result = await backend.syncDeployment(
        {
          siteOrigin: event.siteOrigin ?? '',
          currentContentHash,
          publishedContentHash: existing?.publishedContentHash ?? null,
          engineVersion: BOOK_TYPST_ENGINE_VERSION,
          publishedEngineVersion: existing?.publishedEngineVersion ?? null,
          pluginVersion: event.targetVersion,
          syncedPluginVersion: existing?.syncedPluginVersion ?? null,
          lastBuildAt: existing?.lastBuildAt ?? null,
          lastBuildStatus: existing?.lastBuildStatus ?? 'idle',
          nowIso,
        },
        {
          targetVersion: event.targetVersion,
          preserveSchedule: true,
          dryRun: false,
        }
      );
      await stateStore.saveState({
        syncedPluginVersion: result.targetVersion,
        updatedAt: nowIso,
      });
    },

    routes: [...controlPlaneRoutes, ...httpRoutes],
  };
}
