import {
  type AssetHandler,
  type AuthProvider,
  type Clock,
  type DiscussionStore,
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
  BOOK_PUBLISHING_PLUGIN_ID,
  type CachedPublicPodcastSeoEpisodes,
  createKinloomServer,
  createPluginSigningKeyDeriver,
  GoogleOAuthProvider,
  hasScheduledPlugins,
  KinloomHttpError,
  type KinloomServerPlugin,
  type KinloomServerPorts,
  MCP_SERVER_PLUGIN_ID,
  type OgImageCache,
  type OgImageRasterizer,
  OPEN_FINANCE_PLUGIN_ID,
  PAGE_VISIT_STATS_PLUGIN_ID,
  type PageVisitStatsStore,
  PRONUNCIATION_PLUGIN_ID,
  type PublicPodcastSeoEpisodeCacheStore,
  RECIPES_PLUGIN_ID,
  RecentErrorRingBuffer,
  runPluginScheduledHooks,
  type SiteUpdatePort,
  SiteUpdateService,
  SystemClock,
  validateAndCompilePluginRoutes,
  WEEKLY_DIGEST_PLUGIN_ID,
  WORKERS_OBSERVABILITY_PLUGIN_ID,
} from '@kinloom/server';
import { createCloudflareAssetHandler } from './adapters/cloudflareAssets.js';
import { CloudflareEmailSender } from './adapters/cloudflareEmailSender.js';
import { createCloudflareOgImageCache } from './adapters/cloudflareOgCache.js';
import {
  CloudflareWorkersSelfUpdateAdapter,
  createWebhookSiteUpdateDeployHook,
  resolveCloudflareWorkersCredentials,
  resolveSiteUpdateDeployHookUrl,
  type SigstoreTrustedRoot,
} from './adapters/cloudflareWorkersSelfUpdate.js';
import { ensureD1SchemaBootstrapped } from './adapters/d1/autoBootstrap.js';
import { D1DiscussionStore } from './adapters/d1/discussionStore.js';
import { backfillMediaUrlReferences } from './adapters/d1/mediaUrlReferences.js';
import { backfillPersonNarrativeLinks } from './adapters/d1/personNarrativeLinks.js';
import { backfillPortraitMediaLinks } from './adapters/d1/portraitMediaLinks.js';
import { backfillReadingSourceLinks } from './adapters/d1/readingSourceLinks.js';
import {
  loadSiteRuntimeConfig,
  type PersistedWorkerRuntimeOptions,
  persistSiteRuntimeConfig,
} from './adapters/d1/runtimeConfigStore.js';
import { getD1SchemaCapability } from './adapters/d1/schemaCapabilities.js';
import { probeD1SchemaMigrationLevel } from './adapters/d1/schemaProbe.js';
import { D1PageVisitStatsStore } from './adapters/d1PageVisitStatsStore.js';
import { createLazyD1PluginMigrator, D1PluginDatabaseFactory } from './adapters/d1PluginDatabase.js';
import { D1PluginSettingsStore } from './adapters/d1PluginSettingsStore.js';
import { D1PronunciationLexiconStore } from './adapters/d1PronunciationLexiconStore.js';
import { createD1ArchiveRepository } from './adapters/d1Repository.js';
import { D1SiteUpdateAdapter, type D1SiteUpdateApplyHook } from './adapters/d1SiteUpdateStore.js';
import { D1UserOnboardingStore } from './adapters/d1UserOnboardingStore.js';
import { R2IncrementalPatchBundleCache } from './adapters/r2BundleCache.js';
import { R2MediaStore } from './adapters/r2MediaStore.js';
import { ResendEmailSender } from './adapters/resendEmailSender.js';
import type {
  D1Database,
  ExecutionContext,
  ExportedHandler,
  KinloomWorkerEnv,
  ScheduledController,
} from './types.js';

export const KINLOOM_WORKER_VERSION = '1.6.10';

export const BUILTIN_SERVER_PLUGIN_IDS: readonly string[] = [
  BOOK_PUBLISHING_PLUGIN_ID,
  RECIPES_PLUGIN_ID,
  OPEN_FINANCE_PLUGIN_ID,
  PAGE_VISIT_STATS_PLUGIN_ID,
  WORKERS_OBSERVABILITY_PLUGIN_ID,
  PRONUNCIATION_PLUGIN_ID,
  MCP_SERVER_PLUGIN_ID,
  WEEKLY_DIGEST_PLUGIN_ID,
];

const BUILTIN_SERVER_PLUGIN_ID_SET = new Set<string>(BUILTIN_SERVER_PLUGIN_IDS);

export function classifyWorkerServerPlugins(plugins: readonly KinloomServerPlugin[]): {
  readonly enabledBuiltinPluginIds: readonly string[];
  readonly customServerPluginIds: readonly string[];
} {
  const enabledBuiltinPluginIds: string[] = [];
  const customServerPluginIds: string[] = [];
  for (const plugin of plugins) {
    const id = plugin.id.trim();
    if (!id) {
      continue;
    }
    if (BUILTIN_SERVER_PLUGIN_ID_SET.has(id)) {
      enabledBuiltinPluginIds.push(id);
    } else {
      customServerPluginIds.push(id);
    }
  }
  return { enabledBuiltinPluginIds, customServerPluginIds };
}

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
  buildPronunciationPrompt,
  Chirp3HdPronunciationAudioGenerator,
  type Chirp3HdPronunciationAudioGeneratorOptions,
  CLOUD_TTS_SYNTHESIZE_ENDPOINT,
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
  createMcpServerPlugin,
  createMockBookPublisherAdapter,
  createOpenFinancePlugin,
  createPageVisitStatsPlugin,
  createPronunciationPlugin,
  createRecipesServerPlugin,
  createWorkersObservabilityPlugin,
  type DailyVisitPoint,
  DEFAULT_CHIRP3_HD_LANGUAGE,
  DEFAULT_CHIRP3_HD_VOICE,
  DEFAULT_GEMINI_TTS_MODEL,
  DEFAULT_GEMINI_TTS_VOICE,
  DEFAULT_OPENAI_TTS_MODEL,
  DEFAULT_OPENAI_TTS_VOICE,
  DEFAULT_RECIPES_RUNTIME_SETTINGS,
  DONATION_PLATFORM_IDS,
  DONATION_PLATFORM_REGISTRY,
  type DonationPlatformId,
  type DonationPlatformSpec,
  type DonationUrlValidationResult,
  type DynamicOgRequestOptions,
  formatCurrencyCents,
  GeminiPronunciationAudioGenerator,
  type GeminiPronunciationAudioGeneratorOptions,
  handleDynamicOgRequest,
  InMemoryPageVisitStatsStore,
  isCloudflareBrowserQuickActionBinding,
  isCloudflareWebAnalyticsToken,
  isWebAnalyticsEnabled,
  type KinloomServerPlugin,
  type LuluBookPublisherOptions,
  MCP_SERVER_PLUGIN_ID,
  type McpServerPluginOptions,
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
  OpenAiSpeechPronunciationGenerator,
  type OpenAiSpeechPronunciationGeneratorOptions,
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
  RECIPES_SEARCH_INDEXES_MIGRATION_SQL,
  type RecipesRepository,
  type RecipesRuntimeSettings,
  type RecipesServerPluginOptions,
  type RenderPrivacyPolicyOptions,
  renderCloudflareWebAnalyticsBeaconHtml,
  renderPrivacyPolicyHtml,
  resolveChirp3HdVoiceName,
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
  WEEKLY_DIGEST_PLUGIN_ID,
  type WebAnalyticsOptions,
  WORKERS_OBSERVABILITY_PLUGIN_ID,
  type WorkersObservabilityLogLevel,
  type WorkersObservabilityLogRecord,
  type WorkersObservabilityPluginOptions,
  type WorkersObservabilitySink,
  type WorkersSecurityTelemetryOption,
  wrapPcmAsWav,
} from '@kinloom/server';
export {
  type CloudflareAssetHandlerOptions,
  createCloudflareAssetHandler,
} from './adapters/cloudflareAssets.js';
export {
  buildMagicLinkEmailMessage,
  buildMagicLinkMimeMessage,
  buildTransactionalEmailMessage,
  CloudflareEmailSender,
  type CloudflareEmailSenderOptions,
  DEFAULT_EMAIL_FROM,
  encodeRfc2047Base64,
} from './adapters/cloudflareEmailSender.js';
export {
  type CloudflareOgImageCacheOptions,
  createCloudflareOgImageCache,
} from './adapters/cloudflareOgCache.js';
export {
  CLOUDFLARE_WORKERS_SECRET_KEYS,
  type CloudflareWorkersCredentials,
  CloudflareWorkersSelfUpdateAdapter,
  type CloudflareWorkersSelfUpdateOptions,
  computeCloudflareAssetHash,
  computeSha256Hex,
  createWebhookSiteUpdateDeployHook,
  DEFAULT_CLOUDFLARE_API_BASE,
  DEFAULT_WORKER_COMPATIBILITY_DATE,
  isAllowedReleaseUrl,
  type ReleaseMigrationEntry,
  type ReleaseMigrationsManifest,
  type ReleaseSpaAssetEntry,
  type ReleaseSpaAssetsManifest,
  resolveCloudflareWorkersCredentials,
  resolveSiteUpdateDeployHookUrl,
  resolveWorkerCompatibilityDate,
  SITE_UPDATE_SETTINGS_PLUGIN_ID,
  validateAdditiveMigrationSql,
  type WebhookSiteUpdateDeployHookOptions,
} from './adapters/cloudflareWorkersSelfUpdate.js';
export {
  type AutoBootstrapResult,
  CORE_BOOTSTRAP_STATEMENTS,
  ensureD1SchemaBootstrapped,
  ensureDiscussionsAndViewerRoleSchema,
  ensurePersonNarrativeLinksSchema,
} from './adapters/d1/autoBootstrap.js';
export { D1DiscussionStore } from './adapters/d1/discussionStore.js';
export {
  type BackfillMediaUrlReferencesOptions,
  type BackfillMediaUrlReferencesResult,
  backfillMediaUrlReferences,
} from './adapters/d1/mediaUrlReferences.js';
export {
  type BackfillPersonNarrativeLinksOptions,
  type BackfillPersonNarrativeLinksResult,
  backfillPersonNarrativeLinks,
} from './adapters/d1/personNarrativeLinks.js';
export {
  type BackfillPortraitMediaLinksOptions,
  type BackfillPortraitMediaLinksResult,
  backfillPortraitMediaLinks,
} from './adapters/d1/portraitMediaLinks.js';
export {
  type BackfillReadingSourceLinksOptions,
  type BackfillReadingSourceLinksResult,
  backfillReadingSourceLinks,
} from './adapters/d1/readingSourceLinks.js';
export {
  ensureSiteUpdateCheckpointsWorkerVersionColumn,
  loadSiteRuntimeConfig,
  type PersistedSiteRuntimeRecord,
  type PersistedWorkerRuntimeOptions,
  persistSiteRuntimeConfig,
  SITE_RUNTIME_CONFIG_DDL,
} from './adapters/d1/runtimeConfigStore.js';
export { D1PageVisitStatsStore } from './adapters/d1PageVisitStatsStore.js';
export {
  createD1PluginMigrationExecutor,
  createD1RecipesRepository,
  createLazyD1PluginMigrator,
  D1PluginDatabaseFactory,
  D1PluginDatabasePort,
  runD1PluginMigrations,
} from './adapters/d1PluginDatabase.js';
export { D1PluginSettingsStore } from './adapters/d1PluginSettingsStore.js';
export { D1PronunciationLexiconStore } from './adapters/d1PronunciationLexiconStore.js';
export {
  createD1ArchiveRepository,
  type D1ArchiveRepositoryOptions,
} from './adapters/d1Repository.js';
export {
  D1SiteUpdateAdapter,
  type D1SiteUpdateAdapterOptions,
  type D1SiteUpdateApplyHook,
} from './adapters/d1SiteUpdateStore.js';
export { D1UserOnboardingStore } from './adapters/d1UserOnboardingStore.js';
export {
  DEFAULT_COMPILED_BUNDLE_KEY,
  R2IncrementalPatchBundleCache,
  type R2IncrementalPatchBundleCacheOptions,
} from './adapters/r2BundleCache.js';
export { R2MediaStore } from './adapters/r2MediaStore.js';
export {
  RESEND_EMAILS_ENDPOINT,
  ResendEmailSender,
  type ResendEmailSenderOptions,
} from './adapters/resendEmailSender.js';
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
  discussionStore?: DiscussionStore;
  ogImageRasterizer?: OgImageRasterizer;
  ogImageCache?: OgImageCache;
  siteUpdatePort?: SiteUpdatePort;
  siteUpdateDeployHook?: D1SiteUpdateApplyHook;
  siteUpdateFetch?: typeof fetch;
  siteUpdateReleaseRepo?: string;
  siteUpdateHealthOrigin?: string;
  siteUpdateProvenanceTrustedRoot?: SigstoreTrustedRoot;
  onPluginError?: (pluginId: string, error: unknown) => void;
  buildCommitSha?: string;
  buildTimestamp?: string;
  workersCompatibilityDate?: string;
  recentErrorsCapacity?: number;
  autoBootstrapD1?: boolean;
  /** Internal flag set by `selfHostedEntry` so reading D1 config does not redundantly re-write itself. */
  skipRuntimeConfigPersistence?: boolean;
}

function extractCanonicalHttpsOrigin(rawUrl: string | null | undefined): string | null {
  if (typeof rawUrl !== 'string') {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (
      parsed.protocol === 'https:' &&
      host !== 'localhost' &&
      host !== '127.0.0.1' &&
      host !== '[::1]' &&
      host !== '::1'
    ) {
      return parsed.origin;
    }
  } catch {
    return null;
  }
  return null;
}

function resolveHealthCheckOrigin(
  options: CreateCloudflareWorkerOptions,
  env: KinloomWorkerEnv,
  requestUrl?: string,
  persistedSiteOrigin?: string | null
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
      // Fall through to persisted origin or default
    }
  }
  if (persistedSiteOrigin) {
    return persistedSiteOrigin;
  }
  return 'https://localhost';
}

const d1PluginSettingsStoreByDb = new WeakMap<D1Database, D1PluginSettingsStore>();
const assetHandlerByBinding = new WeakMap<
  object,
  { readonly siteConfig: KinloomSiteConfig; readonly handler: AssetHandler }
>();
const MAX_PUBLIC_PODCAST_SEO_CACHE_ENTRIES_PER_DB = 16;
const publicPodcastSeoEpisodesByDb = new WeakMap<D1Database, Map<string, CachedPublicPodcastSeoEpisodes>>();
const BACKGROUND_BACKFILL_BATCH_SIZE = 500;
const BACKGROUND_BACKFILL_MAX_BATCHES = 20;
const mediaUrlRefsCatchupScheduledDbs = new WeakSet<D1Database>();
const portraitMediaLinksCatchupScheduledDbs = new WeakSet<D1Database>();
const readingSourceLinksCatchupScheduledDbs = new WeakSet<D1Database>();
const personNarrativeLinksCatchupScheduledDbs = new WeakSet<D1Database>();

function getOrCreateCloudflareAssetHandler(
  assets: KinloomWorkerEnv['ASSETS'],
  siteConfig: KinloomSiteConfig
): AssetHandler {
  if (
    assets !== undefined &&
    assets !== null &&
    (typeof assets === 'object' || typeof assets === 'function')
  ) {
    const cached = assetHandlerByBinding.get(assets);
    if (cached && cached.siteConfig === siteConfig) {
      return cached.handler;
    }
    const handler = createCloudflareAssetHandler(assets, { siteConfig });
    assetHandlerByBinding.set(assets, { siteConfig, handler });
    return handler;
  }
  return createCloudflareAssetHandler(assets, { siteConfig });
}

function maybeScheduleBackgroundBackfill(db: D1Database, clock: Clock, ctx?: ExecutionContext): void {
  if (!ctx || db === null || (typeof db !== 'object' && typeof db !== 'function')) {
    return;
  }
  const runMediaRefs =
    !mediaUrlRefsCatchupScheduledDbs.has(db) &&
    getD1SchemaCapability(db, 'mediaUrlReferencesTable') === true &&
    getD1SchemaCapability(db, 'mediaUrlReferences') !== true;
  const runPortraitLinks =
    !portraitMediaLinksCatchupScheduledDbs.has(db) &&
    getD1SchemaCapability(db, 'portraitMediaLinksTable') === true &&
    getD1SchemaCapability(db, 'portraitMediaLinks') !== true;
  const runReadingSourceLinks =
    !readingSourceLinksCatchupScheduledDbs.has(db) &&
    getD1SchemaCapability(db, 'readingSourceLinksTable') === true &&
    getD1SchemaCapability(db, 'readingSourceLinks') !== true;
  const runPersonNarrativeLinks =
    !personNarrativeLinksCatchupScheduledDbs.has(db) &&
    getD1SchemaCapability(db, 'personNarrativeLinksTable') === true &&
    getD1SchemaCapability(db, 'personNarrativeLinks') !== true;
  if (!runMediaRefs && !runPortraitLinks && !runReadingSourceLinks && !runPersonNarrativeLinks) {
    return;
  }
  if (runMediaRefs) {
    mediaUrlRefsCatchupScheduledDbs.add(db);
  }
  if (runPortraitLinks) {
    portraitMediaLinksCatchupScheduledDbs.add(db);
  }
  if (runReadingSourceLinks) {
    readingSourceLinksCatchupScheduledDbs.add(db);
  }
  if (runPersonNarrativeLinks) {
    personNarrativeLinksCatchupScheduledDbs.add(db);
  }
  const nowIso = clock.nowIso();
  ctx.waitUntil(
    (async () => {
      if (runMediaRefs) {
        try {
          await backfillMediaUrlReferences(db, {
            batchSize: BACKGROUND_BACKFILL_BATCH_SIZE,
            maxBatches: BACKGROUND_BACKFILL_MAX_BATCHES,
            nowIso,
          });
        } catch {
          // Non-fatal: pre-0015 schemas or transient D1 errors fall back safely to legacy lookup.
        }
      }
      if (runPortraitLinks) {
        try {
          await backfillPortraitMediaLinks(db, {
            batchSize: BACKGROUND_BACKFILL_BATCH_SIZE,
            maxBatches: BACKGROUND_BACKFILL_MAX_BATCHES,
            nowIso,
          });
        } catch {
          // Non-fatal: pre-0018 schemas or transient D1 errors fall back safely to legacy lookup.
        }
      }
      if (runReadingSourceLinks) {
        try {
          await backfillReadingSourceLinks(db, {
            batchSize: BACKGROUND_BACKFILL_BATCH_SIZE,
            maxBatches: BACKGROUND_BACKFILL_MAX_BATCHES,
            nowIso,
          });
        } catch {
          // Non-fatal: pre-0022 schemas or transient D1 errors fall back safely to legacy lookup.
        }
      }
      if (runPersonNarrativeLinks) {
        try {
          await backfillPersonNarrativeLinks(db, {
            batchSize: BACKGROUND_BACKFILL_BATCH_SIZE,
            maxBatches: BACKGROUND_BACKFILL_MAX_BATCHES,
            nowIso,
          });
        } catch {
          // Non-fatal: legacy schemas without person_narrative_links fall back safely to legacy lookup.
        }
      }
    })()
  );
}

/**
 * Memoizes one stateless {@link D1PluginSettingsStore} per `D1Database` binding inside a
 * Worker isolate so isolate-level plugin settings caches (such as `workersObservability` 10s TTL)
 * keep stable store identity across warm requests.
 */
export function getOrCreateD1PluginSettingsStore(db: D1Database): D1PluginSettingsStore {
  if (db === null || (typeof db !== 'object' && typeof db !== 'function')) {
    return new D1PluginSettingsStore(db);
  }
  let store = d1PluginSettingsStoreByDb.get(db);
  if (!store) {
    store = new D1PluginSettingsStore(db);
    d1PluginSettingsStoreByDb.set(db, store);
  }
  return store;
}

/**
 * Returns a bounded per-`D1Database` isolate cache store for public `/podcast` HTML SEO episodes.
 * Stores only plain resolved `PodcastEpisode[]` arrays (never Promises or I/O handles, preventing
 * Cloudflare Error 1101), keyed by `(privacyFingerprint, referenceYear)`, and requires
 * `headRevisionId > 0`. Callers must only wire this store when `mode === 'public'`.
 */
function createD1PublicPodcastSeoEpisodeCacheStore(
  db: D1Database,
  privacyConfig: KinloomSiteConfig['privacy']
): PublicPodcastSeoEpisodeCacheStore | undefined {
  if (db === null || (typeof db !== 'object' && typeof db !== 'function')) {
    return undefined;
  }
  const privacyKey = JSON.stringify(privacyConfig ?? null);
  const toKey = (referenceYear: number): string => `${privacyKey}\0${referenceYear}`;

  return {
    get(referenceYear: number): CachedPublicPodcastSeoEpisodes | null {
      const cached = publicPodcastSeoEpisodesByDb.get(db)?.get(toKey(referenceYear));
      return cached && Number.isFinite(cached.headRevisionId) && cached.headRevisionId > 0 ? cached : null;
    },
    set(entry: CachedPublicPodcastSeoEpisodes): void {
      if (!Number.isFinite(entry.headRevisionId) || entry.headRevisionId <= 0) {
        return;
      }
      let perDb = publicPodcastSeoEpisodesByDb.get(db);
      if (!perDb) {
        perDb = new Map();
        publicPodcastSeoEpisodesByDb.set(db, perDb);
      }
      const key = toKey(entry.referenceYear);
      const existing = perDb.get(key);
      if (existing && entry.headRevisionId < existing.headRevisionId) {
        return;
      }
      if (!existing && perDb.size >= MAX_PUBLIC_PODCAST_SEO_CACHE_ENTRIES_PER_DB) {
        const oldestKey = perDb.keys().next().value;
        if (oldestKey !== undefined) {
          perDb.delete(oldestKey);
        }
      }
      perDb.set(key, {
        headRevisionId: entry.headRevisionId,
        referenceYear: entry.referenceYear,
        episodes: entry.episodes,
      });
    },
    delete(referenceYear: number): void {
      publicPodcastSeoEpisodesByDb.get(db)?.delete(toKey(referenceYear));
    },
  };
}

export function resolveDefaultEmailSender(
  options: Pick<CreateCloudflareWorkerOptions, 'emailSender'>,
  env: Pick<KinloomWorkerEnv, 'RESEND_API_KEY' | 'EMAIL_FROM' | 'SEND_EMAIL'>,
  clock: Clock
): EmailSender {
  if (options.emailSender) {
    return options.emailSender;
  }
  const resendApiKey = env.RESEND_API_KEY?.trim();
  if (resendApiKey) {
    return new ResendEmailSender({
      apiKey: resendApiKey,
      fromEmail: env.EMAIL_FROM,
    });
  }
  return new CloudflareEmailSender({
    binding: env.SEND_EMAIL,
    fromEmail: env.EMAIL_FROM,
    clock,
  });
}

/**
 * Thin Cloudflare Worker entrypoint factory.
 * Wires D1, R2, Cloudflare Email Service, and ASSETS adapters into portable createKinloomServer,
 * persists runtime site identity into D1 `site_runtime_config` for self-contained upgrades,
 * and exports a `scheduled()` handler for automated maintenance-window self-updates.
 */
export function createCloudflareWorker(
  options: CreateCloudflareWorkerOptions
): ExportedHandler<KinloomWorkerEnv> {
  const plugins = options.plugins ? [...options.plugins] : [];
  const compiledPluginRoutes = validateAndCompilePluginRoutes(plugins);
  const pluginsWithMigrations = plugins.filter(
    (plugin) =>
      Boolean(plugin.databaseNamespace) && Array.isArray(plugin.migrations) && plugin.migrations.length > 0
  );
  const ensurePluginMigrations = createLazyD1PluginMigrator();
  const { enabledBuiltinPluginIds, customServerPluginIds } = classifyWorkerServerPlugins(plugins);
  const isolateRecentErrors = new RecentErrorRingBuffer(options.recentErrorsCapacity);
  const runtimeConfigPersistedOriginByDb = new WeakMap<D1Database, string | null>();
  let d1Bootstrapped = false;

  function isPluginAccessOrActivationPath(pathname: string): boolean {
    if (pathname.startsWith('/api/admin/plugin-settings') || pathname.startsWith('/api/plugins/')) {
      return true;
    }
    const cleanPath = pathname.length > 1 && pathname.endsWith('/') ? pathname.replace(/\/+$/, '') : pathname;
    for (const compiled of compiledPluginRoutes) {
      if (
        compiled.normalizedPrefix === '/' ||
        cleanPath === compiled.normalizedPrefix ||
        cleanPath.startsWith(`${compiled.normalizedPrefix}/`)
      ) {
        return true;
      }
    }
    return false;
  }

  function buildPersistedWorkerOptions(
    env: KinloomWorkerEnv,
    siteOrigin?: string | null
  ): PersistedWorkerRuntimeOptions {
    const archiveMode: 'public' | 'private' = env.ARCHIVE_MODE === 'public' ? 'public' : 'private';
    const compatDate = options.workersCompatibilityDate ?? env.KINLOOM_COMPATIBILITY_DATE ?? null;
    const resolvedOrigin =
      extractCanonicalHttpsOrigin(siteOrigin) ??
      extractCanonicalHttpsOrigin(env.SITE_ORIGIN) ??
      extractCanonicalHttpsOrigin(options.siteUpdateHealthOrigin);
    return {
      archiveMode,
      enabledBuiltinPluginIds,
      hasCustomServerPlugins: customServerPluginIds.length > 0,
      customServerPluginIds,
      hasOgImageRasterizer: Boolean(options.ogImageRasterizer),
      compatibilityDate: compatDate,
      ...(resolvedOrigin ? { siteOrigin: resolvedOrigin } : {}),
    };
  }

  async function ensureRuntimeConfigSavedOnce(
    env: KinloomWorkerEnv,
    clock: Clock,
    requestUrl?: string
  ): Promise<void> {
    if (options.skipRuntimeConfigPersistence || !env.DB) {
      return;
    }
    const observedOrigin =
      extractCanonicalHttpsOrigin(env.SITE_ORIGIN) ??
      extractCanonicalHttpsOrigin(options.siteUpdateHealthOrigin) ??
      extractCanonicalHttpsOrigin(requestUrl);
    if (runtimeConfigPersistedOriginByDb.has(env.DB)) {
      const savedOrigin = runtimeConfigPersistedOriginByDb.get(env.DB) ?? null;
      if (!observedOrigin || savedOrigin === observedOrigin) {
        return;
      }
    }
    // Execute independently per request; never share a D1 I/O Promise across Worker requests (Cloudflare Error 1101).
    let effectiveOrigin = observedOrigin;
    if (!effectiveOrigin) {
      const existing = await loadSiteRuntimeConfig(env.DB);
      effectiveOrigin = extractCanonicalHttpsOrigin(existing?.workerOptions.siteOrigin);
    }
    const saved = await persistSiteRuntimeConfig(env.DB, {
      siteConfig: options.siteConfig,
      workerOptions: buildPersistedWorkerOptions(env, effectiveOrigin),
      updatedAt: clock.now().toISOString(),
    });
    if (saved) {
      runtimeConfigPersistedOriginByDb.set(env.DB, effectiveOrigin);
    }
  }

  async function buildSiteUpdatePort(params: {
    readonly env: KinloomWorkerEnv;
    readonly clock: Clock;
    readonly pluginSettingsStore: PluginSettingsStore;
    readonly shouldReadSecretStore: boolean;
    readonly requestUrl?: string;
    readonly persistedSiteOrigin?: string | null;
  }): Promise<SiteUpdatePort> {
    if (options.siteUpdatePort) {
      return options.siteUpdatePort;
    }

    const healthCheckOrigin = resolveHealthCheckOrigin(
      options,
      params.env,
      params.requestUrl,
      params.persistedSiteOrigin
    );
    const secretLookupStore = params.shouldReadSecretStore ? params.pluginSettingsStore : undefined;
    let deployHook: D1SiteUpdateApplyHook | undefined = options.siteUpdateDeployHook;
    let hasCustomDeployHook = Boolean(options.siteUpdateDeployHook);

    if (!deployHook) {
      const [credentials, webhookUrl] = await Promise.all([
        resolveCloudflareWorkersCredentials(params.env, secretLookupStore),
        resolveSiteUpdateDeployHookUrl(params.env, secretLookupStore),
      ]);

      const compatDate = options.workersCompatibilityDate ?? params.env.KINLOOM_COMPATIBILITY_DATE;
      const cfSelfUpdate = credentials
        ? new CloudflareWorkersSelfUpdateAdapter({
            db: params.env.DB,
            bucket: params.env.MEDIA_BUCKET,
            clock: params.clock,
            currentVersion: KINLOOM_WORKER_VERSION,
            credentials,
            healthCheckOrigin,
            siteConfig: options.siteConfig,
            persistedWorkerOptions: buildPersistedWorkerOptions(params.env, healthCheckOrigin),
            customServerPluginIds,
            ...(options.siteUpdateReleaseRepo !== undefined
              ? { releaseRepo: options.siteUpdateReleaseRepo }
              : {}),
            ...(compatDate !== undefined ? { compatibilityDate: compatDate } : {}),
            ...(options.siteUpdateFetch !== undefined ? { fetchImpl: options.siteUpdateFetch } : {}),
            ...(options.siteUpdateProvenanceTrustedRoot !== undefined
              ? { provenanceTrustedRoot: options.siteUpdateProvenanceTrustedRoot }
              : {}),
          })
        : undefined;

      if (webhookUrl) {
        hasCustomDeployHook = true;
        deployHook = createWebhookSiteUpdateDeployHook({
          deployHookUrl: webhookUrl,
          healthCheckOrigin,
          ...(options.siteUpdateFetch !== undefined ? { fetchImpl: options.siteUpdateFetch } : {}),
          ...(cfSelfUpdate !== undefined ? { fallbackRollbackHook: cfSelfUpdate } : {}),
        });
      } else if (cfSelfUpdate) {
        deployHook = cfSelfUpdate;
      }
    }

    return new D1SiteUpdateAdapter({
      db: params.env.DB,
      bucket: params.env.MEDIA_BUCKET,
      clock: params.clock,
      currentVersion: KINLOOM_WORKER_VERSION,
      customServerPluginIds,
      hasCustomDeployHook,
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
      await ensureRuntimeConfigSavedOnce(env, clock, request.url);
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
      const emailSender = resolveDefaultEmailSender(options, env, clock);
      const authProvider =
        options.authProvider ??
        (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
          ? new GoogleOAuthProvider({
              clientId: env.GOOGLE_CLIENT_ID,
              clientSecret: env.GOOGLE_CLIENT_SECRET,
            })
          : undefined);
      const assetHandler = getOrCreateCloudflareAssetHandler(env.ASSETS, options.siteConfig);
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
      const pluginSettingsStore = options.pluginSettingsStore ?? getOrCreateD1PluginSettingsStore(env.DB);
      const pluginDatabaseFactory = options.pluginDatabaseFactory ?? new D1PluginDatabaseFactory(env.DB);
      const pageVisitStatsStore = options.pageVisitStatsStore ?? new D1PageVisitStatsStore(env.DB);
      const userOnboardingStore = options.userOnboardingStore ?? new D1UserOnboardingStore(env.DB);
      const discussionStore = options.discussionStore ?? new D1DiscussionStore(env.DB);
      const ogImageRasterizer = options.ogImageRasterizer;
      const ogImageCache = options.ogImageCache ?? createCloudflareOgImageCache({ bucket: env.MEDIA_BUCKET });

      let requestPathname = '';
      try {
        requestPathname = new URL(request.url).pathname;
      } catch {
        requestPathname = '';
      }
      const isSiteUpdateRoute = requestPathname.startsWith('/api/admin/updates');
      if (
        options.autoBootstrapD1 &&
        pluginsWithMigrations.length > 0 &&
        isPluginAccessOrActivationPath(requestPathname)
      ) {
        await ensurePluginMigrations(env.DB, pluginsWithMigrations, clock);
      }

      const siteUpdatePort = await buildSiteUpdatePort({
        env,
        clock,
        pluginSettingsStore,
        shouldReadSecretStore: isSiteUpdateRoute,
        requestUrl: request.url,
      });

      const podcastSeoEpisodeCacheStore =
        mode === 'public'
          ? createD1PublicPodcastSeoEpisodeCacheStore(env.DB, options.siteConfig.privacy)
          : undefined;

      const server = createKinloomServer({
        siteConfig: options.siteConfig,
        mode,
        sessionSecret: env.SESSION_SECRET,
        ...(podcastSeoEpisodeCacheStore !== undefined ? { podcastSeoEpisodeCacheStore } : {}),
        ...(env.SESSION_SECRET_PREVIOUS !== undefined
          ? { previousSessionSecret: env.SESSION_SECRET_PREVIOUS }
          : {}),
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
          discussionStore,
          ...(ogImageRasterizer !== undefined ? { ogImageRasterizer } : {}),
          ogImageCache,
          siteUpdatePort,
          ...(env.BROWSER !== undefined ? { browserBinding: env.BROWSER } : {}),
          plugins,
        },
      });

      const response = await server.fetch(
        request,
        ctx ? { waitUntil: (promise) => ctx.waitUntil(promise) } : undefined
      );
      maybeScheduleBackgroundBackfill(env.DB, clock, ctx);
      return response;
    },

    async scheduled(
      controller: ScheduledController,
      env: KinloomWorkerEnv,
      ctx?: ExecutionContext
    ): Promise<void> {
      if (options.autoBootstrapD1 && !d1Bootstrapped) {
        await ensureD1SchemaBootstrapped(env.DB);
        d1Bootstrapped = true;
      }
      const clock = options.clock ?? new SystemClock();
      try {
        await backfillMediaUrlReferences(env.DB, {
          batchSize: BACKGROUND_BACKFILL_BATCH_SIZE,
          maxBatches: BACKGROUND_BACKFILL_MAX_BATCHES,
          nowIso: clock.nowIso(),
        });
      } catch {
        // Non-fatal: pre-0015 schemas without media_url_references fall back safely to legacy lookup.
      }
      try {
        await backfillPortraitMediaLinks(env.DB, {
          batchSize: BACKGROUND_BACKFILL_BATCH_SIZE,
          maxBatches: BACKGROUND_BACKFILL_MAX_BATCHES,
          nowIso: clock.nowIso(),
        });
      } catch {
        // Non-fatal: pre-0018 schemas without portrait_media_links fall back safely to legacy lookup.
      }
      try {
        await backfillReadingSourceLinks(env.DB, {
          batchSize: BACKGROUND_BACKFILL_BATCH_SIZE,
          maxBatches: BACKGROUND_BACKFILL_MAX_BATCHES,
          nowIso: clock.nowIso(),
        });
      } catch {
        // Non-fatal: pre-0022 schemas without reading_source_links fall back safely to legacy lookup.
      }
      try {
        await backfillPersonNarrativeLinks(env.DB, {
          batchSize: BACKGROUND_BACKFILL_BATCH_SIZE,
          maxBatches: BACKGROUND_BACKFILL_MAX_BATCHES,
          nowIso: clock.nowIso(),
        });
      } catch {
        // Non-fatal: legacy schemas without person_narrative_links fall back safely to legacy lookup.
      }
      await ensureRuntimeConfigSavedOnce(env, clock);
      const persistedRuntime =
        !options.siteUpdateHealthOrigin && !env.SITE_ORIGIN ? await loadSiteRuntimeConfig(env.DB) : null;
      const persistedSiteOrigin = persistedRuntime?.workerOptions.siteOrigin ?? null;
      const pluginSettingsStore = options.pluginSettingsStore ?? getOrCreateD1PluginSettingsStore(env.DB);
      const cronExpr = controller?.cron ?? 'unknown';

      async function runScheduledSiteUpdate(): Promise<void> {
        const siteUpdatePort = await buildSiteUpdatePort({
          env,
          clock,
          pluginSettingsStore,
          shouldReadSecretStore: true,
          persistedSiteOrigin,
        });

        if (!siteUpdatePort.supportsLiveApply) {
          console.warn(
            JSON.stringify({
              event: 'kinloom.scheduled_update',
              outcome: 'skipped',
              reason: 'live_apply_unconfigured',
              cron: cronExpr,
              version: KINLOOM_WORKER_VERSION,
            })
          );
          return;
        }

        const policy = await siteUpdatePort.getPolicy();
        if (policy.mode === 'manual') {
          console.info(
            JSON.stringify({
              event: 'kinloom.scheduled_update',
              outcome: 'skipped',
              reason: 'policy_manual',
              cron: cronExpr,
              version: KINLOOM_WORKER_VERSION,
            })
          );
          return;
        }
        if (!isWithinMaintenanceWindowUtc(policy.maintenance_window_utc, clock.now())) {
          console.info(
            JSON.stringify({
              event: 'kinloom.scheduled_update',
              outcome: 'skipped',
              reason: 'outside_maintenance_window',
              cron: cronExpr,
              maintenance_window_utc: policy.maintenance_window_utc,
              now_utc: clock.now().toISOString(),
            })
          );
          return;
        }

        const startedAt = clock.now().toISOString();
        const service = new SiteUpdateService(siteUpdatePort, clock);
        try {
          const result = await service.runAutoUpdateIfEligible();
          if (!result) {
            console.info(
              JSON.stringify({
                event: 'kinloom.scheduled_update',
                outcome: 'skipped',
                reason: 'no_eligible_release',
                cron: cronExpr,
                mode: policy.mode,
                version: KINLOOM_WORKER_VERSION,
              })
            );
            return;
          }
          if (result.run.status === 'succeeded') {
            console.info(
              JSON.stringify({
                event: 'kinloom.scheduled_update',
                outcome: 'applied',
                cron: cronExpr,
                from_version: result.run.from_version,
                to_version: result.run.to_version,
                run_id: result.run.run_id,
              })
            );
            return;
          }
          isolateRecentErrors.record({
            timestamp: result.run.completed_at,
            route: '/scheduled/site-update',
            status: 500,
            errorCode:
              result.run.status === 'rolled_back'
                ? 'SCHEDULED_UPDATE_ROLLED_BACK'
                : 'SCHEDULED_UPDATE_FAILED',
          });
          console.error(
            JSON.stringify({
              event: 'kinloom.scheduled_update',
              outcome: result.run.status,
              cron: cronExpr,
              from_version: result.run.from_version,
              to_version: result.run.to_version,
              run_id: result.run.run_id,
              error_message: result.run.error_message,
            })
          );
        } catch (error) {
          const completedAt = clock.now().toISOString();
          const errorCode = error instanceof KinloomHttpError ? error.code : 'SCHEDULED_UPDATE_EXCEPTION';
          const status = error instanceof KinloomHttpError ? error.status : 500;
          const message = error instanceof Error ? error.message : String(error);
          isolateRecentErrors.record({
            timestamp: completedAt,
            route: '/scheduled/site-update',
            status,
            errorCode,
          });
          console.error(
            JSON.stringify({
              event: 'kinloom.scheduled_update',
              outcome: 'failed',
              cron: cronExpr,
              code: errorCode,
              error_message: message,
              version: KINLOOM_WORKER_VERSION,
            })
          );
          try {
            const stamp = completedAt.replaceAll(/[^0-9]/g, '').slice(0, 14);
            await siteUpdatePort.recordRun({
              run_id: `upd_${stamp}_err`,
              kind: 'apply',
              status: 'failed',
              from_version: KINLOOM_WORKER_VERSION,
              to_version: KINLOOM_WORKER_VERSION,
              triggered_by: 'auto-update-policy',
              trigger_source: 'auto_policy',
              started_at: startedAt,
              completed_at: completedAt,
              checkpoint_id: null,
              error_message: `${errorCode}: ${message}`,
              steps: [
                {
                  step: 'preflight',
                  status: 'fail',
                  detail: `${errorCode}: ${message}`,
                  duration_ms: 0,
                },
              ],
            });
          } catch {
            // Best-effort diagnostic persistence; never mask scheduled failure log
          }
        }
      }

      async function runScheduledPlugins(): Promise<void> {
        if (!hasScheduledPlugins(plugins)) {
          return;
        }
        if (pluginsWithMigrations.length > 0) {
          await ensurePluginMigrations(env.DB, pluginsWithMigrations, clock);
        }
        const mode: 'public' | 'private' = env.ARCHIVE_MODE === 'public' ? 'public' : 'private';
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
        const emailSender = resolveDefaultEmailSender(options, env, clock);
        const assetHandler = getOrCreateCloudflareAssetHandler(env.ASSETS, options.siteConfig);
        const pluginDatabaseFactory = options.pluginDatabaseFactory ?? new D1PluginDatabaseFactory(env.DB);
        const pronunciationLexiconStore =
          options.pronunciationLexiconStore ?? new D1PronunciationLexiconStore(env.DB);
        const pageVisitStatsStore = options.pageVisitStatsStore ?? new D1PageVisitStatsStore(env.DB);
        const userOnboardingStore = options.userOnboardingStore ?? new D1UserOnboardingStore(env.DB);
        const discussionStore = options.discussionStore ?? new D1DiscussionStore(env.DB);
        const resolvedSiteOrigin =
          extractCanonicalHttpsOrigin(env.SITE_ORIGIN) ??
          extractCanonicalHttpsOrigin(options.siteUpdateHealthOrigin) ??
          extractCanonicalHttpsOrigin(persistedSiteOrigin) ??
          undefined;

        const ports: KinloomServerPorts = {
          repository,
          bundleCache,
          mediaStore,
          emailSender,
          clock,
          assetHandler,
          pronunciationLexiconStore,
          pluginSettingsStore,
          pluginDatabaseFactory,
          pageVisitStatsStore,
          userOnboardingStore,
          discussionStore,
          ...(env.BROWSER !== undefined ? { browserBinding: env.BROWSER } : {}),
          plugins,
        };

        await runPluginScheduledHooks(
          plugins,
          (plugin) => {
            const pluginDb = plugin.databaseNamespace
              ? pluginDatabaseFactory.forPlugin(plugin.id, plugin.databaseNamespace)
              : undefined;
            const derivePluginSigningKey =
              env.SESSION_SECRET && env.SESSION_SECRET.length >= 16
                ? createPluginSigningKeyDeriver(env.SESSION_SECRET, plugin.id)
                : undefined;
            return {
              cron: cronExpr,
              scheduledTime: controller?.scheduledTime ?? clock.now().getTime(),
              siteConfig: options.siteConfig,
              ports,
              mode,
              ...(resolvedSiteOrigin !== undefined ? { siteOrigin: resolvedSiteOrigin } : {}),
              ...(pluginDb !== undefined ? { pluginDb } : {}),
              ...(derivePluginSigningKey !== undefined ? { derivePluginSigningKey } : {}),
              ...(ctx ? { waitUntil: (promise: Promise<unknown>) => ctx.waitUntil(promise) } : {}),
            };
          },
          (pluginId, error) => {
            const message = error instanceof Error ? error.message : String(error);
            isolateRecentErrors.record({
              timestamp: clock.now().toISOString(),
              route: `/scheduled/plugin/${pluginId}`,
              status: 500,
              errorCode: 'SCHEDULED_PLUGIN_ERROR',
            });
            console.error(
              JSON.stringify({
                event: 'kinloom.scheduled_plugin',
                outcome: 'failed',
                plugin_id: pluginId,
                cron: cronExpr,
                error_message: message.slice(0, 200),
              })
            );
            options.onPluginError?.(pluginId, error);
          }
        );
      }

      const stageResults = await Promise.allSettled([runScheduledSiteUpdate(), runScheduledPlugins()]);
      for (const [stageIdx, result] of stageResults.entries()) {
        if (result.status === 'rejected') {
          const stageName = stageIdx === 0 ? 'site_update' : 'plugins';
          const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
          isolateRecentErrors.record({
            timestamp: clock.now().toISOString(),
            route: `/scheduled/${stageName}`,
            status: 500,
            errorCode: 'SCHEDULED_STAGE_EXCEPTION',
          });
          console.error(
            JSON.stringify({
              event: 'kinloom.scheduled_stage',
              stage: stageName,
              outcome: 'failed',
              cron: cronExpr,
              error_message: message.slice(0, 200),
            })
          );
        }
      }
    },
  };
}

export { createWeeklyDigestPlugin, WEEKLY_DIGEST_PLUGIN_MIGRATIONS } from '@kinloom/server';
