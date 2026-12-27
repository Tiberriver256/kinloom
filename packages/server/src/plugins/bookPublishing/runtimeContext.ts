import {
  type BookPublishingBackend,
  evaluateBookBackendChangeCheck,
  type KinloomServerPluginContext,
  type PluginSettingScalarValue,
} from '@kinloom/core';
import { randomBase64Url } from '../../crypto.js';
import { KinloomHttpError } from '../../errors.js';
import type { KinloomServerPorts } from '../../http/pluginLifecycle.js';
import { KINLOOM_SERVER_VERSION } from '../../version.js';
import {
  type BookPublishingJobsStore,
  InMemoryBookPublishingJobsStore,
  SqlBookPublishingJobsStore,
} from './jobsStore.js';
import {
  CLOUDFLARE_BROWSER_QUICK_ACTION_MIN_COMPATIBILITY_DATE,
  type CloudflareBrowserBinding,
  createCloudflareBrowserBindingPdfRenderer,
  createCloudflareBrowserPdfRenderer,
  isCloudflareBrowserQuickActionBinding,
} from './pdfEngine.js';
import { createLuluBookPublisherAdapter, createMockBookPublisherAdapter } from './publishers.js';
import {
  type BookPublishingStateStore,
  InMemoryBookPublishingStateStore,
  SqlBookPublishingStateStore,
} from './stateStore.js';
import {
  BOOK_PUBLISHING_PLUGIN_ID,
  type BookBindingStyle,
  type BookPaperStock,
  type BookPublisherEnvironment,
  type BookPublisherProvider,
  type BookPublisherProviderId,
  type BookShippingLevel,
  type BookTrimPresetId,
  type PdfRendererPort,
} from './types.js';

export interface BookPublishingRuntimeConfig {
  readonly publisherProvider: BookPublisherProviderId;
  readonly environment: BookPublisherEnvironment;
  readonly defaultTrimPreset: BookTrimPresetId;
  readonly defaultBinding: BookBindingStyle;
  readonly defaultPaperStock: BookPaperStock;
  readonly defaultShippingLevel: BookShippingLevel;
  readonly contactEmail: string;
  readonly cloudflareAccountId: string;
  readonly includeHeirloomRecipes: boolean;
}

export interface BookPublishingSecrets {
  readonly luluClientId: string | null;
  readonly luluClientSecret: string | null;
  readonly luluWebhookSecret: string | null;
  readonly cloudflareBrowserApiToken: string | null;
}

export interface BookPublishingServerPluginOptions {
  /**
   * When false, returns an inert disabled plugin with zero routes, zero settingsSchema,
   * and zero runtime footprint. Defaults to true when explicitly invoked.
   */
  readonly enabled?: boolean;
  readonly defaultProvider?: BookPublisherProviderId;
  readonly defaultEnvironment?: BookPublisherEnvironment;
  readonly defaultTrimPreset?: BookTrimPresetId;
  readonly defaultBinding?: BookBindingStyle;
  readonly defaultPaperStock?: BookPaperStock;
  readonly defaultShippingLevel?: BookShippingLevel;
  readonly defaultContactEmail?: string;
  readonly defaultCloudflareAccountId?: string;
  readonly defaultIncludeHeirloomRecipes?: boolean;
  /** Optional custom PDF renderer override. */
  readonly pdfRenderer?: PdfRendererPort;
  /** Optional native Cloudflare Workers Browser Rendering binding (`env.BROWSER`). */
  readonly browserBinding?: CloudflareBrowserBinding;
  /** Optional custom publisher factory override for tests or custom POD providers. */
  readonly publisherFactory?: (params: {
    readonly config: BookPublishingRuntimeConfig;
    readonly secrets: {
      readonly luluClientId: string | null;
      readonly luluClientSecret: string | null;
      readonly luluWebhookSecret: string | null;
    };
  }) => BookPublisherProvider;
  /** Optional fetch implementation forwarded to LuluBookPublisherAdapter. */
  readonly fetchImpl?: typeof fetch;
  /** Secret used to sign expiring artifact capability URLs (defaults to per-instance random secret). */
  readonly artifactSigningSecret?: string;
  /** Lifetime of signed artifact capability tokens in seconds (default: 7200 = 2 hours). */
  readonly artifactTokenTtlSeconds?: number;
  /** Optional pluggable book publishing backend (@kinloom/book-backend-*). */
  readonly bookBackend?: BookPublishingBackend;
  /** Optional factory to build a book publishing backend from saved plugin settings & secrets. */
  readonly bookBackendFactory?: (params: {
    readonly settings: Readonly<Record<string, PluginSettingScalarValue>>;
    readonly secrets: Readonly<Record<string, string | null>>;
    readonly fetchImpl?: typeof fetch | undefined;
  }) => BookPublishingBackend | null;
  /** Optional bearer token for external CI schedulers polling /build-check and uploading to /artifacts/publish. */
  readonly ciPublishToken?: string;
}

export const BOOK_PUBLISHING_MEDIA_ROUTE = '/api/plugins/book-publishing/media';
export const DEFAULT_ARTIFACT_TTL_SECONDS = 2 * 60 * 60;

export function parseReferenceYear(iso: string): number {
  const yr = Number.parseInt(iso.slice(0, 4), 10);
  return Number.isInteger(yr) && yr >= 1900 ? yr : 2026;
}

export interface BookPublishingRuntimeContext {
  readonly options: BookPublishingServerPluginOptions;
  readonly initialConfig: BookPublishingRuntimeConfig;
  runtimeConfig: BookPublishingRuntimeConfig;
  readonly artifactTokenTtlSeconds: number;
  readonly mockPublisherSingleton: BookPublisherProvider;
  readonly fallbackJobsStore: InMemoryBookPublishingJobsStore;
  readonly fallbackStateStore: InMemoryBookPublishingStateStore;
  readonly defaultStaticFallbackBackend: BookPublishingBackend;
  resolveArtifactSigningSecret(
    ctx: Pick<KinloomServerPluginContext, 'derivePluginSigningKey'>
  ): Promise<string>;
  resolvePdfRenderer(params: {
    readonly config: BookPublishingRuntimeConfig;
    readonly secrets: { readonly cloudflareBrowserApiToken: string | null };
    readonly browserBinding?: CloudflareBrowserBinding | undefined;
  }): PdfRendererPort | null;
  requirePdfRenderer(params: {
    readonly config: BookPublishingRuntimeConfig;
    readonly secrets: { readonly cloudflareBrowserApiToken: string | null };
    readonly browserBinding?: CloudflareBrowserBinding | undefined;
  }): PdfRendererPort;
  resolveJobsStore(ctx: Pick<KinloomServerPluginContext, 'pluginDb'>): BookPublishingJobsStore;
  resolveStateStore(ctx: Pick<KinloomServerPluginContext, 'pluginDb'>): BookPublishingStateStore;
  resolvePublisherProvider(params: {
    readonly config: BookPublishingRuntimeConfig;
    readonly secrets: {
      readonly luluClientId: string | null;
      readonly luluClientSecret: string | null;
      readonly luluWebhookSecret: string | null;
    };
  }): BookPublisherProvider;
  resolveCiPublishToken(ports: KinloomServerPorts): Promise<string | null>;
  resolveBookBackend(ports: KinloomServerPorts): Promise<BookPublishingBackend>;
}

function createStaticFallbackBackend(): BookPublishingBackend {
  return {
    id: 'kinloom-book-backend-static-fallback',
    kind: 'static',
    displayName: 'Static Pipeline (Built-In Fallback)',
    version: KINLOOM_SERVER_VERSION,
    capabilities: {
      supportsLiveHealth: false,
      supportsSchedule: false,
      supportsManualTrigger: false,
      supportsDeploymentSync: false,
    },
    checkForChanges: async (bCtx) => evaluateBookBackendChangeCheck(bCtx),
    triggerBuild: async (bCtx) => ({
      accepted: false,
      status: 'skipped_unchanged',
      runId: null,
      runUrl: null,
      triggeredAt: bCtx.nowIso,
      message:
        'Static sites render books during the static publish pipeline. Configure GitHub Actions or Cloudflare Container for live triggers.',
    }),
    getSchedule: async () => ({
      supported: false,
      enabled: false,
      cron: null,
      timezone: 'UTC',
      description: 'Rendered during static site publish pipeline.',
      lastRunAt: null,
      nextRunAt: null,
      source: 'static_pipeline',
    }),
    updateSchedule: async () => {
      throw new Error('Static pipeline does not support live schedule updates.');
    },
    getHealth: async (bCtx) => ({
      backendId: 'kinloom-book-backend-static-fallback',
      backendKind: 'static',
      status: 'static_pipeline',
      monitored: false,
      summary: 'Static site pipeline — no external live publisher daemon to monitor.',
      checkedAt: bCtx.nowIso,
      contentHashDrift:
        bCtx.publishedContentHash === null || bCtx.publishedContentHash !== bCtx.currentContentHash,
      pluginVersionDrift: false,
      deployedPluginVersion: bCtx.syncedPluginVersion ?? bCtx.pluginVersion,
      expectedPluginVersion: bCtx.pluginVersion,
      currentContentHash: bCtx.currentContentHash,
      publishedContentHash: bCtx.publishedContentHash,
      lastBuildAt: bCtx.lastBuildAt,
      lastBuildStatus: bCtx.lastBuildStatus,
      checks: [],
    }),
    inspectSetup: async (bCtx) => ({
      backendId: 'kinloom-book-backend-static-fallback',
      backendKind: 'static',
      ready: true,
      summary:
        'Static pipeline fallback is active. Register @kinloom/book-backend-github-actions or @kinloom/book-backend-cloudflare-container for automated scheduled builds.',
      checkedAt: bCtx.nowIso,
      checks: [
        {
          id: 'static-pipeline',
          label: 'Static build pipeline',
          status: 'pass',
          detail: 'Books are compiled via the unified Single-IR Typst engine during static publish.',
        },
      ],
    }),
    syncDeployment: async (bCtx, req) => ({
      updated: false,
      targetVersion: req.targetVersion,
      previousVersion: bCtx.syncedPluginVersion,
      targetResource: 'static_pipeline',
      summary: 'Static pipeline requires no external workflow or container deployment sync.',
      syncedAt: bCtx.nowIso,
    }),
  };
}

export function createBookPublishingRuntimeContext(
  options: BookPublishingServerPluginOptions = {}
): BookPublishingRuntimeContext {
  const initialConfig: BookPublishingRuntimeConfig = {
    publisherProvider: options.defaultProvider ?? 'mock',
    environment: options.defaultEnvironment ?? 'sandbox',
    defaultTrimPreset: options.defaultTrimPreset ?? 'us-letter-landscape',
    defaultBinding: options.defaultBinding ?? 'hardcover-casewrap-glossy',
    defaultPaperStock: options.defaultPaperStock ?? '80lb-coated-white-color',
    defaultShippingLevel: options.defaultShippingLevel ?? 'ground',
    contactEmail: options.defaultContactEmail ?? '',
    cloudflareAccountId: options.defaultCloudflareAccountId ?? '',
    includeHeirloomRecipes: options.defaultIncludeHeirloomRecipes ?? false,
  };

  let fallbackRandomSigningSecret: string | null = options.artifactSigningSecret ?? null;
  const artifactTokenTtlSeconds = options.artifactTokenTtlSeconds ?? DEFAULT_ARTIFACT_TTL_SECONDS;
  const mockPublisherSingleton = createMockBookPublisherAdapter();
  const fallbackJobsStore = new InMemoryBookPublishingJobsStore();
  const fallbackStateStore = new InMemoryBookPublishingStateStore();
  const defaultStaticFallbackBackend = createStaticFallbackBackend();

  function resolvePdfRenderer(params: {
    readonly config: BookPublishingRuntimeConfig;
    readonly secrets: { readonly cloudflareBrowserApiToken: string | null };
    readonly browserBinding?: CloudflareBrowserBinding | undefined;
  }): PdfRendererPort | null {
    if (options.pdfRenderer) {
      return options.pdfRenderer;
    }
    const binding = options.browserBinding ?? params.browserBinding;
    if (isCloudflareBrowserQuickActionBinding(binding)) {
      return createCloudflareBrowserBindingPdfRenderer({ binding });
    }
    const accountId = params.config.cloudflareAccountId.trim();
    const apiToken = params.secrets.cloudflareBrowserApiToken?.trim() ?? '';
    if (accountId && apiToken) {
      return createCloudflareBrowserPdfRenderer({
        accountId,
        apiToken,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      });
    }
    return null;
  }

  function requirePdfRenderer(params: {
    readonly config: BookPublishingRuntimeConfig;
    readonly secrets: { readonly cloudflareBrowserApiToken: string | null };
    readonly browserBinding?: CloudflareBrowserBinding | undefined;
  }): PdfRendererPort {
    const renderer = resolvePdfRenderer(params);
    if (!renderer) {
      const binding = options.browserBinding ?? params.browserBinding;
      if (binding !== undefined) {
        throw new KinloomHttpError(
          503,
          'PDF_RENDERER_NOT_CONFIGURED',
          `env.BROWSER is bound, but env.BROWSER.quickAction('pdf', ...) is unavailable. Set compatibility_date >= "${CLOUDFLARE_BROWSER_QUICK_ACTION_MIN_COMPATIBILITY_DATE}" in wrangler.jsonc or add your Cloudflare Account ID and Cloudflare Browser Rendering API Token in Site Administration -> Plugins & Publishing -> Archival Book Publishing.`
        );
      }
      throw new KinloomHttpError(
        503,
        'PDF_RENDERER_NOT_CONFIGURED',
        `Cloudflare Browser Rendering is required to compile print-ready PDFs. Bind "browser": { "binding": "BROWSER" } with compatibility_date >= "${CLOUDFLARE_BROWSER_QUICK_ACTION_MIN_COMPATIBILITY_DATE}" in wrangler.jsonc or add your Cloudflare Account ID and Cloudflare Browser Rendering API Token in Site Administration -> Plugins & Publishing -> Archival Book Publishing.`
      );
    }
    return renderer;
  }

  async function resolveArtifactSigningSecret(
    ctx: Pick<KinloomServerPluginContext, 'derivePluginSigningKey'>
  ): Promise<string> {
    if (options.artifactSigningSecret) {
      return options.artifactSigningSecret;
    }
    if (typeof ctx.derivePluginSigningKey === 'function') {
      return ctx.derivePluginSigningKey('book-artifacts');
    }
    if (fallbackRandomSigningSecret === null) {
      fallbackRandomSigningSecret = randomBase64Url(32);
    }
    return fallbackRandomSigningSecret;
  }

  function resolveJobsStore(ctx: Pick<KinloomServerPluginContext, 'pluginDb'>): BookPublishingJobsStore {
    if (ctx.pluginDb) {
      return new SqlBookPublishingJobsStore(ctx.pluginDb, fallbackJobsStore);
    }
    return fallbackJobsStore;
  }

  function resolveStateStore(ctx: Pick<KinloomServerPluginContext, 'pluginDb'>): BookPublishingStateStore {
    return ctx.pluginDb
      ? new SqlBookPublishingStateStore(ctx.pluginDb, fallbackStateStore)
      : fallbackStateStore;
  }

  function resolvePublisherProvider(params: {
    readonly config: BookPublishingRuntimeConfig;
    readonly secrets: {
      readonly luluClientId: string | null;
      readonly luluClientSecret: string | null;
      readonly luluWebhookSecret: string | null;
    };
  }): BookPublisherProvider {
    if (options.publisherFactory) {
      return options.publisherFactory(params);
    }
    if (params.config.publisherProvider === 'lulu') {
      if (!params.secrets.luluClientId || !params.secrets.luluClientSecret) {
        throw new KinloomHttpError(
          422,
          'BOOK_PUBLISHER_CREDENTIALS_MISSING',
          'Lulu Print API requires lulu_client_id and lulu_client_secret configured in Admin Plugin Settings.'
        );
      }
      return createLuluBookPublisherAdapter({
        environment: params.config.environment,
        clientId: params.secrets.luluClientId,
        clientSecret: params.secrets.luluClientSecret,
        webhookSecret: params.secrets.luluWebhookSecret ?? undefined,
        fetchImpl: options.fetchImpl,
      });
    }
    return mockPublisherSingleton;
  }

  async function resolveCiPublishToken(ports: KinloomServerPorts): Promise<string | null> {
    if (options.ciPublishToken?.trim()) {
      return options.ciPublishToken.trim();
    }
    if (ports.pluginSettingsStore && typeof ports.pluginSettingsStore.getSecretValue === 'function') {
      try {
        const stored = await ports.pluginSettingsStore.getSecretValue(
          BOOK_PUBLISHING_PLUGIN_ID,
          'book_ci_publish_token'
        );
        if (stored?.trim()) return stored.trim();
      } catch {
        // Ignore secret store errors.
      }
    }
    return null;
  }

  async function resolveBookBackend(ports: KinloomServerPorts): Promise<BookPublishingBackend> {
    if (options.bookBackend) {
      return options.bookBackend;
    }
    if (options.bookBackendFactory) {
      let settings: Readonly<Record<string, PluginSettingScalarValue>> = {};
      const secrets: Record<string, string | null> = {};
      if (ports.pluginSettingsStore) {
        try {
          const settingsStore = ports.pluginSettingsStore;
          const secretKeys = ['book_ci_publish_token', 'github_token', 'container_auth_token'] as const;
          const hasSecretReader = typeof settingsStore.getSecretValue === 'function';
          const [stored, ...secretValues] = await Promise.all([
            settingsStore.getSettings(BOOK_PUBLISHING_PLUGIN_ID),
            ...(hasSecretReader
              ? secretKeys.map(
                  (key) =>
                    settingsStore.getSecretValue?.(BOOK_PUBLISHING_PLUGIN_ID, key) ?? Promise.resolve(null)
                )
              : []),
          ]);
          if (stored) settings = stored.values;
          if (hasSecretReader) {
            for (let i = 0; i < secretKeys.length; i += 1) {
              const key = secretKeys[i];
              if (key !== undefined) {
                secrets[key] = secretValues[i] ?? null;
              }
            }
          }
        } catch {
          // Use empty settings fallback.
        }
      }
      const created = options.bookBackendFactory({ settings, secrets, fetchImpl: options.fetchImpl });
      if (created) return created;
    }
    return defaultStaticFallbackBackend;
  }

  return {
    options,
    initialConfig,
    runtimeConfig: { ...initialConfig },
    artifactTokenTtlSeconds,
    mockPublisherSingleton,
    fallbackJobsStore,
    fallbackStateStore,
    defaultStaticFallbackBackend,
    resolveArtifactSigningSecret,
    resolvePdfRenderer,
    requirePdfRenderer,
    resolveJobsStore,
    resolveStateStore,
    resolvePublisherProvider,
    resolveCiPublishToken,
    resolveBookBackend,
  };
}
