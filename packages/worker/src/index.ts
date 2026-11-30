import {
  type AuthProvider,
  type Clock,
  type EmailSender,
  isWithinMaintenanceWindowUtc,
  type KinloomSiteConfig,
  type PluginDatabaseFactory,
  type PluginSettingsStore,
  type PronunciationAudioGenerator,
  type PronunciationLexiconStore,
  type UserOnboardingStore,
} from '@kinloom/core';
import {
  createKinloomServer,
  GoogleOAuthProvider,
  type KinloomServerPlugin,
  type PageVisitStatsStore,
  RecentErrorRingBuffer,
  type SiteUpdatePort,
  SiteUpdateService,
  SystemClock,
  validateAndCompilePluginRoutes,
} from '@kinloom/server';
import { createCloudflareAssetHandler } from './adapters/cloudflareAssets.js';
import { CloudflareEmailSender } from './adapters/cloudflareEmailSender.js';
import {
  CloudflareWorkersSelfUpdateAdapter,
  resolveCloudflareWorkersCredentials,
} from './adapters/cloudflareWorkersSelfUpdate.js';
import { ensureD1SchemaBootstrapped } from './adapters/d1/autoBootstrap.js';
import { probeD1SchemaMigrationLevel } from './adapters/d1/schemaProbe.js';
import { D1PageVisitStatsStore } from './adapters/d1PageVisitStatsStore.js';
import { D1PluginDatabaseFactory } from './adapters/d1PluginDatabase.js';
import { D1PluginSettingsStore } from './adapters/d1PluginSettingsStore.js';
import { D1PronunciationLexiconStore } from './adapters/d1PronunciationLexiconStore.js';
import { createD1ArchiveRepository } from './adapters/d1Repository.js';
import { D1SiteUpdateAdapter, type D1SiteUpdateApplyHook } from './adapters/d1SiteUpdateStore.js';
import { D1UserOnboardingStore } from './adapters/d1UserOnboardingStore.js';
import { R2IncrementalPatchBundleCache } from './adapters/r2BundleCache.js';
import { R2MediaStore } from './adapters/r2MediaStore.js';
import type { ExecutionContext, ExportedHandler, KinloomWorkerEnv, ScheduledController } from './types.js';

export const KINLOOM_WORKER_VERSION = '0.99.0';

export {
  type AdminObservabilityStatsResponse,
  AdminObservabilityStatsResponseSchema,
  type AllowlistedDonationUrl,
  BOOK_BINDING_STYLES,
  BOOK_EDITIONS,
  BOOK_PAPER_STOCKS,
  BOOK_PRINT_JOB_STATUSES,
  BOOK_PUBLISHER_ENVIRONMENTS,
  BOOK_PUBLISHER_PROVIDER_IDS,
  BOOK_PUBLISHING_ARTIFACTS_ROUTE,
  BOOK_PUBLISHING_COMPILE_ROUTE,
  BOOK_PUBLISHING_DATABASE_NAMESPACE,
  BOOK_PUBLISHING_ESTIMATE_ROUTE,
  BOOK_PUBLISHING_INITIAL_MIGRATION_SQL,
  BOOK_PUBLISHING_JOBS_ROUTE,
  BOOK_PUBLISHING_PLUGIN_ID,
  BOOK_PUBLISHING_PLUGIN_MIGRATIONS,
  BOOK_PUBLISHING_ROUTE_PREFIX,
  BOOK_PUBLISHING_STATUS_ROUTE,
  BOOK_PUBLISHING_WEBHOOK_LULU_ROUTE,
  BOOK_SHIPPING_LEVELS,
  BOOK_TRIM_PRESET_IDS,
  BOOK_TRIM_PRESETS,
  type BookBindingStyle,
  type BookBuildReport,
  type BookBuildWarning,
  type BookCompileOptions,
  type BookEdition,
  type BookPaperStock,
  type BookPrintJobRecord,
  type BookPrintJobRequest,
  type BookPrintJobStatus,
  type BookPublisherEnvironment,
  type BookPublisherProvider,
  type BookPublisherProviderId,
  type BookPublishingRuntimeConfig,
  type BookPublishingServerPluginOptions,
  type BookQuoteRequest,
  type BookQuoteResult,
  type BookShippingAddress,
  type BookShippingLevel,
  type BookTrimPresetId,
  type BookTrimPresetSpec,
  buildDonationPlatformUrl,
  buildOpenFinancePublicSummary,
  CLOUDFLARE_BROWSER_BINDING_PDF_ENDPOINT,
  CLOUDFLARE_BROWSER_QUICK_ACTION_MIN_COMPATIBILITY_DATE,
  CLOUDFLARE_WEB_ANALYTICS_BEACON_URL,
  CLOUDFLARE_WEB_ANALYTICS_CONNECT_ORIGIN,
  CLOUDFLARE_WEB_ANALYTICS_PRIVACY_DISCLOSURE_ID,
  CLOUDFLARE_WEB_ANALYTICS_PRIVACY_SUMMARY,
  CLOUDFLARE_WEB_ANALYTICS_SCRIPT_ORIGIN,
  type CloudflareBrowserBinding,
  type CloudflareBrowserBindingPdfRendererOptions,
  type CloudflareBrowserPdfRendererOptions,
  type CloudflareWebAnalyticsToken,
  type CompiledBookDocument,
  computeFundingGoalSummary,
  computeOpenFinanceTotals,
  createBookPublishingServerPlugin,
  createCloudflareBrowserBindingPdfRenderer,
  createCloudflareBrowserPdfRenderer,
  createDefaultOpenFinanceConfig,
  createDeterministicPdfRenderer,
  createLuluBookPublisherAdapter,
  createMockBookPublisherAdapter,
  createOpenFinancePlugin,
  createPageVisitStatsPlugin,
  createPronunciationPlugin,
  createRecipesServerPlugin,
  createWorkersObservabilityPlugin,
  type DailyVisitPoint,
  DEFAULT_RECIPES_RUNTIME_SETTINGS,
  DONATION_PLATFORM_IDS,
  DONATION_PLATFORM_REGISTRY,
  type DonationPlatformId,
  type DonationPlatformSpec,
  type DonationUrlValidationResult,
  type DynamicOgRequestOptions,
  formatCurrencyCents,
  handleDynamicOgRequest,
  InMemoryPageVisitStatsStore,
  isCloudflareBrowserQuickActionBinding,
  isCloudflareWebAnalyticsToken,
  isWebAnalyticsEnabled,
  type KinloomServerPlugin,
  type LuluBookPublisherOptions,
  type MockBookPublisherOptions,
  type ObservabilityCacheOutcome,
  type ObservabilityCacheSummary,
  type ObservabilityCacheTotals,
  type ObservabilityStatsWindow,
  OPEN_FINANCE_ADMIN_ROUTE,
  OPEN_FINANCE_COST_CADENCES,
  OPEN_FINANCE_COST_CATEGORIES,
  OPEN_FINANCE_CURRENCIES,
  OPEN_FINANCE_PLUGIN_ID,
  OPEN_FINANCE_PUBLIC_ROUTE,
  type OpenFinanceAdminConfigResponse,
  type OpenFinanceConfig,
  type OpenFinanceConfigInput,
  type OpenFinanceCostCadence,
  type OpenFinanceCostCategory,
  type OpenFinanceCostItem,
  type OpenFinanceCostTotals,
  type OpenFinanceCurrency,
  type OpenFinanceFundingGoal,
  type OpenFinanceFundingGoalSummary,
  type OpenFinancePlatformConfig,
  type OpenFinancePlatformInput,
  type OpenFinancePluginOptions,
  type OpenFinancePublicCostItem,
  type OpenFinancePublicPlatform,
  type OpenFinancePublicSummary,
  type OpenFinanceVisibility,
  PAGE_VISIT_STATS_ADMIN_ROUTE,
  PAGE_VISIT_STATS_BEACON_ROUTE,
  PAGE_VISIT_STATS_CONFIG_ROUTE,
  PAGE_VISIT_STATS_PLUGIN_ID,
  PAGE_VISIT_STATS_PRIVACY_DISCLOSURE_ID,
  PAGE_VISIT_STATS_PRIVACY_SUMMARY,
  PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE,
  type PageVisitBeaconRequest,
  PageVisitBeaconRequestSchema,
  type PageVisitEntityKind,
  type PageVisitIncrementInput,
  type PageVisitStatsPluginOptions,
  type PageVisitStatsStore,
  type PageVisitTopRow,
  type ParseOpenFinanceConfigResult,
  type PdfRendererPort,
  PRONUNCIATION_PLUGIN_ID,
  type PronunciationFallbackBackend,
  type PronunciationPhonemeMode,
  type PronunciationPluginOptions,
  type PronunciationPluginRuntimeConfig,
  type PronunciationTtsBackend,
  type PublicObservabilityConfigResponse,
  PublicObservabilityConfigResponseSchema,
  type PublicPageVisitCountResponse,
  PublicPageVisitCountResponseSchema,
  parseOpenFinanceConfig,
  RECIPES_API_PREFIX,
  RECIPES_DATABASE_NAMESPACE,
  RECIPES_INITIAL_MIGRATION_SQL,
  RECIPES_PLUGIN_ID,
  RECIPES_PLUGIN_MIGRATIONS,
  type RecipesRepository,
  type RecipesRuntimeSettings,
  type RecipesServerPluginOptions,
  type RenderPrivacyPolicyOptions,
  renderCloudflareWebAnalyticsBeaconHtml,
  renderPrivacyPolicyHtml,
  SERVER_SECURITY_EVENT_TYPES,
  type SecurityTelemetryAlertSink,
  type SecurityTelemetryLogLevel,
  type SecurityTelemetryLogRecord,
  type SecurityTelemetryOptions,
  type SecurityTelemetrySink,
  type ServerCspDirectiveAdditions,
  type ServerDocumentContributions,
  type ServerPrivacyDisclosure,
  type ServerSecurityEvent,
  type ServerSecurityEventType,
  SqlRecipesRepository,
  type TopVisitedPage,
  validateCloudflareWebAnalyticsToken,
  validateDonationPlatformUrl,
  validateOpenFinanceConfig,
  type WebAnalyticsOptions,
  WORKERS_OBSERVABILITY_PLUGIN_ID,
  type WorkersObservabilityLogLevel,
  type WorkersObservabilityLogRecord,
  type WorkersObservabilityPluginOptions,
  type WorkersObservabilitySink,
  type WorkersSecurityTelemetryOption,
} from '@kinloom/server';
export {
  type CloudflareAssetHandlerOptions,
  createCloudflareAssetHandler,
} from './adapters/cloudflareAssets.js';
export {
  buildMagicLinkEmailMessage,
  buildMagicLinkMimeMessage,
  CloudflareEmailSender,
  type CloudflareEmailSenderOptions,
  DEFAULT_EMAIL_FROM,
} from './adapters/cloudflareEmailSender.js';
export {
  CLOUDFLARE_WORKERS_SECRET_KEYS,
  type CloudflareWorkersCredentials,
  CloudflareWorkersSelfUpdateAdapter,
  type CloudflareWorkersSelfUpdateOptions,
  computeSha256Hex,
  DEFAULT_CLOUDFLARE_API_BASE,
  DEFAULT_WORKER_COMPATIBILITY_DATE,
  isAllowedReleaseUrl,
  type ReleaseMigrationEntry,
  type ReleaseMigrationsManifest,
  resolveCloudflareWorkersCredentials,
  SITE_UPDATE_SETTINGS_PLUGIN_ID,
  validateAdditiveMigrationSql,
} from './adapters/cloudflareWorkersSelfUpdate.js';
export {
  type AutoBootstrapResult,
  CORE_BOOTSTRAP_STATEMENTS,
  ensureD1SchemaBootstrapped,
} from './adapters/d1/autoBootstrap.js';
export { D1PageVisitStatsStore } from './adapters/d1PageVisitStatsStore.js';
export {
  createD1PluginMigrationExecutor,
  createD1RecipesRepository,
  D1PluginDatabaseFactory,
  D1PluginDatabasePort,
  runD1PluginMigrations,
} from './adapters/d1PluginDatabase.js';
export { D1PluginSettingsStore } from './adapters/d1PluginSettingsStore.js';
export { D1PronunciationLexiconStore } from './adapters/d1PronunciationLexiconStore.js';
export {
  createD1ArchiveRepository,
  D1ArchiveRepository,
  type D1ArchiveRepositoryOptions,
} from './adapters/d1Repository.js';
export {
  D1SiteUpdateAdapter,
  type D1SiteUpdateAdapterOptions,
  type D1SiteUpdateApplyHook,
} from './adapters/d1SiteUpdateStore.js';
export { D1UserOnboardingStore } from './adapters/d1UserOnboardingStore.js';
export {
  buildPronunciationPrompt,
  Chirp3HdPronunciationAudioGenerator,
  type Chirp3HdPronunciationAudioGeneratorOptions,
  CLOUD_TTS_SYNTHESIZE_ENDPOINT,
  DEFAULT_CHIRP3_HD_LANGUAGE,
  DEFAULT_CHIRP3_HD_VOICE,
  DEFAULT_GEMINI_TTS_MODEL,
  DEFAULT_GEMINI_TTS_VOICE,
  DEFAULT_OPENAI_TTS_MODEL,
  DEFAULT_OPENAI_TTS_VOICE,
  GeminiPronunciationAudioGenerator,
  type GeminiPronunciationAudioGeneratorOptions,
  OpenAiSpeechPronunciationGenerator,
  type OpenAiSpeechPronunciationGeneratorOptions,
  resolveChirp3HdVoiceName,
  wrapPcmAsWav,
} from './adapters/geminiPronunciationGenerator.js';
export {
  DEFAULT_COMPILED_BUNDLE_KEY,
  R2IncrementalPatchBundleCache,
  type R2IncrementalPatchBundleCacheOptions,
} from './adapters/r2BundleCache.js';
export { R2MediaStore } from './adapters/r2MediaStore.js';
export type {
  BrowserRunBinding,
  D1Database,
  D1ExecResult,
  D1Meta,
  D1PreparedStatement,
  D1Result,
  ExecutionContext,
  ExportedHandler,
  Fetcher,
  KinloomWorkerEnv,
  R2Bucket,
  R2Conditional,
  R2GetOptions,
  R2HTTPMetadata,
  R2Object,
  R2ObjectBody,
  R2PutOptions,
  R2Range,
  ScheduledController,
  SendEmailAddress,
  SendEmailBinding,
  SendEmailMessage,
  SendEmailMessageBuilder,
  SendEmailResult,
} from './types.js';

export interface CreateCloudflareWorkerOptions {
  siteConfig: KinloomSiteConfig;
  plugins?: readonly KinloomServerPlugin[];
  clock?: Clock;
  emailSender?: EmailSender;
  authProvider?: AuthProvider;
  pronunciationGenerator?: PronunciationAudioGenerator;
  pronunciationFetch?: typeof fetch;
  pronunciationLexiconStore?: PronunciationLexiconStore;
  pluginSettingsStore?: PluginSettingsStore;
  pluginDatabaseFactory?: PluginDatabaseFactory;
  pageVisitStatsStore?: PageVisitStatsStore;
  userOnboardingStore?: UserOnboardingStore;
  siteUpdatePort?: SiteUpdatePort;
  siteUpdateDeployHook?: D1SiteUpdateApplyHook;
  siteUpdateFetch?: typeof fetch;
  siteUpdateReleaseRepo?: string;
  siteUpdateHealthOrigin?: string;
  onPluginError?: (pluginId: string, error: unknown) => void;
  buildCommitSha?: string;
  buildTimestamp?: string;
  workersCompatibilityDate?: string;
  recentErrorsCapacity?: number;
  autoBootstrapD1?: boolean;
}

function resolveHealthCheckOrigin(
  options: CreateCloudflareWorkerOptions,
  env: KinloomWorkerEnv,
  requestUrl?: string
): string {
  if (options.siteUpdateHealthOrigin) {
    return options.siteUpdateHealthOrigin;
  }
  if (env.SITE_ORIGIN) {
    return env.SITE_ORIGIN;
  }
  if (requestUrl) {
    try {
      return new URL(requestUrl).origin;
    } catch {
      // Fall through to siteConfig or default
    }
  }
  return 'https://localhost';
}

/**
 * Thin Cloudflare Worker entrypoint factory.
 * Wires D1, R2, Cloudflare Email Service, and ASSETS adapters into portable createKinloomServer,
 * and exports a `scheduled()` handler for automated maintenance-window self-updates.
 */
export function createCloudflareWorker(
  options: CreateCloudflareWorkerOptions
): ExportedHandler<KinloomWorkerEnv> {
  const plugins = options.plugins ? [...options.plugins] : [];
  const compiledPluginRoutes = validateAndCompilePluginRoutes(plugins);
  const isolateRecentErrors = new RecentErrorRingBuffer(options.recentErrorsCapacity);
  let d1Bootstrapped = false;

  async function buildSiteUpdatePort(params: {
    readonly env: KinloomWorkerEnv;
    readonly clock: Clock;
    readonly pluginSettingsStore: PluginSettingsStore;
    readonly shouldReadSecretStore: boolean;
    readonly requestUrl?: string;
  }): Promise<SiteUpdatePort> {
    if (options.siteUpdatePort) {
      return options.siteUpdatePort;
    }

    let deployHook: D1SiteUpdateApplyHook | undefined = options.siteUpdateDeployHook;
    if (!deployHook) {
      const credentials = await resolveCloudflareWorkersCredentials(
        params.env,
        params.shouldReadSecretStore ? params.pluginSettingsStore : undefined
      );
      if (credentials) {
        const compatDate = options.workersCompatibilityDate ?? params.env.KINLOOM_COMPATIBILITY_DATE;
        deployHook = new CloudflareWorkersSelfUpdateAdapter({
          db: params.env.DB,
          bucket: params.env.MEDIA_BUCKET,
          clock: params.clock,
          currentVersion: KINLOOM_WORKER_VERSION,
          credentials,
          healthCheckOrigin: resolveHealthCheckOrigin(options, params.env, params.requestUrl),
          ...(options.siteUpdateReleaseRepo !== undefined
            ? { releaseRepo: options.siteUpdateReleaseRepo }
            : {}),
          ...(compatDate !== undefined ? { compatibilityDate: compatDate } : {}),
          ...(options.siteUpdateFetch !== undefined ? { fetchImpl: options.siteUpdateFetch } : {}),
        });
      }
    }

    return new D1SiteUpdateAdapter({
      db: params.env.DB,
      bucket: params.env.MEDIA_BUCKET,
      clock: params.clock,
      currentVersion: KINLOOM_WORKER_VERSION,
      ...(options.siteUpdateReleaseRepo !== undefined ? { releaseRepo: options.siteUpdateReleaseRepo } : {}),
      ...(options.siteUpdateFetch !== undefined ? { fetchImpl: options.siteUpdateFetch } : {}),
      ...(deployHook !== undefined ? { deployHook } : {}),
    });
  }

  return {
    async fetch(request: Request, env: KinloomWorkerEnv, ctx?: ExecutionContext): Promise<Response> {
      if (options.autoBootstrapD1 && !d1Bootstrapped) {
        await ensureD1SchemaBootstrapped(env.DB);
        d1Bootstrapped = true;
      }
      const clock = options.clock ?? new SystemClock();
      const mode = env.ARCHIVE_MODE === 'public' ? 'public' : 'private';

      const repository = createD1ArchiveRepository(env.DB, {
        privacyConfig: options.siteConfig.privacy,
        clock,
      });
      const bundleCache = new R2IncrementalPatchBundleCache({
        bucket: env.MEDIA_BUCKET,
        siteConfig: options.siteConfig,
        clock,
        mode,
      });
      const mediaStore = new R2MediaStore(env.MEDIA_BUCKET);
      const emailSender =
        options.emailSender ??
        new CloudflareEmailSender({
          binding: env.SEND_EMAIL,
          fromEmail: env.EMAIL_FROM,
          clock,
        });
      const authProvider =
        options.authProvider ??
        (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
          ? new GoogleOAuthProvider({
              clientId: env.GOOGLE_CLIENT_ID,
              clientSecret: env.GOOGLE_CLIENT_SECRET,
            })
          : undefined);
      const assetHandler = createCloudflareAssetHandler(env.ASSETS, {
        siteConfig: options.siteConfig,
      });
      const pronunciationGenerator = options.pronunciationGenerator;
      const pronunciationEnv =
        env.GEMINI_API_KEY ||
        env.GEMINI_TTS_MODEL ||
        env.GOOGLE_CLOUD_TTS_API_KEY ||
        env.GCP_PROJECT_ID ||
        env.CHIRP3_HD_VOICE ||
        options.pronunciationFetch
          ? {
              ...(env.GEMINI_API_KEY !== undefined ? { geminiApiKey: env.GEMINI_API_KEY } : {}),
              ...(env.GEMINI_TTS_MODEL !== undefined ? { geminiModel: env.GEMINI_TTS_MODEL } : {}),
              ...(env.GOOGLE_CLOUD_TTS_API_KEY !== undefined
                ? { googleCloudTtsApiKey: env.GOOGLE_CLOUD_TTS_API_KEY }
                : {}),
              ...(env.GCP_PROJECT_ID !== undefined ? { gcpProjectId: env.GCP_PROJECT_ID } : {}),
              ...(env.CHIRP3_HD_VOICE !== undefined ? { chirpVoice: env.CHIRP3_HD_VOICE } : {}),
              ...(options.pronunciationFetch !== undefined ? { fetchImpl: options.pronunciationFetch } : {}),
            }
          : undefined;
      const pronunciationLexiconStore =
        options.pronunciationLexiconStore ?? new D1PronunciationLexiconStore(env.DB);
      const pluginSettingsStore = options.pluginSettingsStore ?? new D1PluginSettingsStore(env.DB);
      const pluginDatabaseFactory = options.pluginDatabaseFactory ?? new D1PluginDatabaseFactory(env.DB);
      const pageVisitStatsStore = options.pageVisitStatsStore ?? new D1PageVisitStatsStore(env.DB);
      const userOnboardingStore = options.userOnboardingStore ?? new D1UserOnboardingStore(env.DB);

      let isSiteUpdateRoute = false;
      try {
        isSiteUpdateRoute = new URL(request.url).pathname.startsWith('/api/admin/updates');
      } catch {
        isSiteUpdateRoute = false;
      }

      const siteUpdatePort = await buildSiteUpdatePort({
        env,
        clock,
        pluginSettingsStore,
        shouldReadSecretStore: isSiteUpdateRoute,
        requestUrl: request.url,
      });

      const server = createKinloomServer({
        siteConfig: options.siteConfig,
        mode,
        sessionSecret: env.SESSION_SECRET,
        ...(env.BOOTSTRAP_ADMIN_EMAIL !== undefined
          ? { bootstrapAdminEmail: env.BOOTSTRAP_ADMIN_EMAIL }
          : {}),
        ...(options.onPluginError !== undefined ? { onPluginError: options.onPluginError } : {}),
        compiledPluginRoutes,
        diagnostics: {
          workerVersion: KINLOOM_WORKER_VERSION,
          platform: 'cloudflare-workers',
          buildCommitSha: options.buildCommitSha ?? env.KINLOOM_BUILD_SHA ?? null,
          buildTimestamp: options.buildTimestamp ?? env.KINLOOM_BUILD_TIMESTAMP ?? null,
          workersCompatibilityDate:
            options.workersCompatibilityDate ?? env.KINLOOM_COMPATIBILITY_DATE ?? null,
          getSchemaMigrationLevel: () => probeD1SchemaMigrationLevel(env.DB),
          recentErrorBuffer: isolateRecentErrors,
        },
        ports: {
          repository,
          bundleCache,
          mediaStore,
          emailSender,
          ...(authProvider !== undefined ? { authProvider } : {}),
          clock,
          assetHandler,
          ...(pronunciationGenerator !== undefined ? { pronunciationGenerator } : {}),
          ...(pronunciationEnv !== undefined ? { pronunciationEnv } : {}),
          pronunciationLexiconStore,
          pluginSettingsStore,
          pluginDatabaseFactory,
          pageVisitStatsStore,
          userOnboardingStore,
          siteUpdatePort,
          ...(env.BROWSER !== undefined ? { browserBinding: env.BROWSER } : {}),
          plugins,
        },
      });

      return server.fetch(request, ctx ? { waitUntil: (promise) => ctx.waitUntil(promise) } : undefined);
    },

    async scheduled(_controller: ScheduledController, env: KinloomWorkerEnv): Promise<void> {
      if (options.autoBootstrapD1 && !d1Bootstrapped) {
        await ensureD1SchemaBootstrapped(env.DB);
        d1Bootstrapped = true;
      }
      const clock = options.clock ?? new SystemClock();
      const pluginSettingsStore = options.pluginSettingsStore ?? new D1PluginSettingsStore(env.DB);
      const siteUpdatePort = await buildSiteUpdatePort({
        env,
        clock,
        pluginSettingsStore,
        shouldReadSecretStore: true,
      });

      if (!siteUpdatePort.supportsLiveApply) {
        return;
      }

      const policy = await siteUpdatePort.getPolicy();
      if (policy.mode === 'manual') {
        return;
      }
      if (!isWithinMaintenanceWindowUtc(policy.maintenance_window_utc, clock.now())) {
        return;
      }

      const service = new SiteUpdateService(siteUpdatePort, clock);
      await service.runAutoUpdateIfEligible();
    },
  };
}
