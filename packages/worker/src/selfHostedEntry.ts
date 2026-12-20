import {
  type BookPublishingBackend,
  type Clock,
  type KinloomSiteConfig,
  type PluginSettingScalarValue,
  parseKinloomConfig,
} from '@kinloom/core';
import { hasScheduledPlugins, type OgImageRasterizer, SystemClock } from '@kinloom/server';
import {
  BOOK_PUBLISHING_PLUGIN_ID,
  BUILTIN_SERVER_PLUGIN_IDS,
  createBookPublishingServerPlugin,
  createCloudflareWorker,
  createLazyD1PluginMigrator,
  createMcpServerPlugin,
  createOpenFinancePlugin,
  createPageVisitStatsPlugin,
  createPronunciationPlugin,
  createRecipesServerPlugin,
  createWeeklyDigestPlugin,
  createWorkersObservabilityPlugin,
  type ExecutionContext,
  type ExportedHandler,
  type KinloomServerPlugin,
  type KinloomWorkerEnv,
  loadSiteRuntimeConfig,
  MCP_SERVER_PLUGIN_ID,
  OPEN_FINANCE_PLUGIN_ID,
  PAGE_VISIT_STATS_PLUGIN_ID,
  PRONUNCIATION_PLUGIN_ID,
  RECIPES_PLUGIN_ID,
  type ScheduledController,
  WEEKLY_DIGEST_PLUGIN_ID,
  WORKERS_OBSERVABILITY_PLUGIN_ID,
} from './index.js';

export interface SelfHostedBookBackendGitHubConfig {
  readonly owner: string;
  readonly repo: string;
  readonly branch: string;
  readonly workflowPath?: string;
  readonly githubToken: string | null;
  readonly ciPublishTokenConfigured: boolean;
}

export interface SelfHostedBookBackendFactoryParams {
  readonly settings: Readonly<Record<string, PluginSettingScalarValue>>;
  readonly secrets: Readonly<Record<string, string | null>>;
  readonly env: Partial<KinloomWorkerEnv>;
  readonly github: SelfHostedBookBackendGitHubConfig;
  readonly fetchImpl?: typeof fetch | undefined;
}

export type SelfHostedBookBackendFactory = (
  params: SelfHostedBookBackendFactoryParams
) => BookPublishingBackend | null;

export interface SelfHostedWorkerOverrides {
  readonly clock?: Clock;
  readonly siteUpdateFetch?: typeof fetch;
  readonly autoBootstrapD1?: boolean;
  readonly ogImageRasterizer?: OgImageRasterizer;
  readonly bookBackendFactory?: SelfHostedBookBackendFactory;
}

/**
 * Built-in server plugins that default to disabled in `plugin_settings` until an admin
 * explicitly enables them in Admin Settings. Always mounted across all resolution branches
 * so upgraded and explicitly-configured archives can discover and toggle them.
 */
export const ALWAYS_MOUNTED_OFF_BY_DEFAULT_BUILTIN_PLUGIN_IDS: readonly string[] = [
  MCP_SERVER_PLUGIN_ID,
  WEEKLY_DIGEST_PLUGIN_ID,
];

const PLUGIN_ALIAS_MAP: Readonly<Record<string, string>> = {
  [BOOK_PUBLISHING_PLUGIN_ID]: BOOK_PUBLISHING_PLUGIN_ID,
  'book-publishing': BOOK_PUBLISHING_PLUGIN_ID,
  book_publishing: BOOK_PUBLISHING_PLUGIN_ID,
  bookpublishing: BOOK_PUBLISHING_PLUGIN_ID,
  '@kinloom/book-publishing': BOOK_PUBLISHING_PLUGIN_ID,
  [RECIPES_PLUGIN_ID]: RECIPES_PLUGIN_ID,
  recipes: RECIPES_PLUGIN_ID,
  '@kinloom/recipes': RECIPES_PLUGIN_ID,
  [OPEN_FINANCE_PLUGIN_ID]: OPEN_FINANCE_PLUGIN_ID,
  'open-finance': OPEN_FINANCE_PLUGIN_ID,
  open_finance: OPEN_FINANCE_PLUGIN_ID,
  '@kinloom/open-finance': OPEN_FINANCE_PLUGIN_ID,
  [MCP_SERVER_PLUGIN_ID]: MCP_SERVER_PLUGIN_ID,
  'mcp-server': MCP_SERVER_PLUGIN_ID,
  mcp_server: MCP_SERVER_PLUGIN_ID,
  mcp: MCP_SERVER_PLUGIN_ID,
  '@kinloom/mcp-server': MCP_SERVER_PLUGIN_ID,
  [WEEKLY_DIGEST_PLUGIN_ID]: WEEKLY_DIGEST_PLUGIN_ID,
  'weekly-digest': WEEKLY_DIGEST_PLUGIN_ID,
  weekly_digest: WEEKLY_DIGEST_PLUGIN_ID,
  '@kinloom/weekly-digest': WEEKLY_DIGEST_PLUGIN_ID,
  [PAGE_VISIT_STATS_PLUGIN_ID]: PAGE_VISIT_STATS_PLUGIN_ID,
  'page-visit-stats': PAGE_VISIT_STATS_PLUGIN_ID,
  page_visit_stats: PAGE_VISIT_STATS_PLUGIN_ID,
  'observability-stats': PAGE_VISIT_STATS_PLUGIN_ID,
  [WORKERS_OBSERVABILITY_PLUGIN_ID]: WORKERS_OBSERVABILITY_PLUGIN_ID,
  'workers-observability': WORKERS_OBSERVABILITY_PLUGIN_ID,
  workers_observability: WORKERS_OBSERVABILITY_PLUGIN_ID,
  [PRONUNCIATION_PLUGIN_ID]: PRONUNCIATION_PLUGIN_ID,
  pronunciation: PRONUNCIATION_PLUGIN_ID,
  pronunciations: PRONUNCIATION_PLUGIN_ID,
};

function toTitleCaseWords(slug: string): string {
  const words = slug
    .replaceAll(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) {
    return 'Kinloom';
  }
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()).join(' ');
}

/**
 * Derives a valid fallback `KinloomSiteConfig` from Worker environment bindings
 * (`SITE_ORIGIN`, `CLOUDFLARE_WORKER_SCRIPT_NAME`) when neither `KINLOOM_SITE_CONFIG_JSON`
 * nor D1 `site_runtime_config` is populated yet.
 */
export function buildFallbackSiteConfigFromEnv(env: Partial<KinloomWorkerEnv>): KinloomSiteConfig {
  let rawStem = env.CLOUDFLARE_WORKER_SCRIPT_NAME?.trim() ?? '';
  if (!rawStem && env.SITE_ORIGIN) {
    try {
      const host = new URL(env.SITE_ORIGIN).hostname;
      rawStem = host.split('.')[0] ?? '';
    } catch {
      rawStem = '';
    }
  }
  const cleanStem = rawStem.replace(/-archive(?:-worker)?$/i, '').trim() || 'Family';
  const familyName = toTitleCaseWords(cleanStem);
  const gedcomSource = `${
    cleanStem
      .toUpperCase()
      .replaceAll(/[^A-Z0-9]+/g, '_')
      .replaceAll(/^_+|_+$/g, '') || 'KINLOOM'
  }_ARCHIVE`;
  const branchId =
    cleanStem
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, '-')
      .replaceAll(/^-+|-+$/g, '') || 'main';

  return parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: familyName === 'Family' ? 'Family Archive' : `${familyName} Family Archive`,
      familyName,
      gedcomSourceName: gedcomSource,
      description: `Archival family history explorer for the ${familyName} lineage.`,
    },
    defaultBranchId: branchId,
    branches: [
      {
        id: branchId,
        label: `${familyName} Line`,
        surnames: [familyName],
        lineageGroups: ['pivot_ancestor', 'ancestor', 'descendant'],
        supportsDirectMode: true,
      },
    ],
  });
}

export function resolveEnabledBuiltinPluginIds(params: {
  readonly siteConfig: KinloomSiteConfig;
  readonly persistedPluginIds?: readonly string[];
  readonly preferSiteConfigPlugins?: boolean;
}): readonly string[] {
  const hasExplicitSiteConfigPlugins =
    Array.isArray(params.siteConfig.plugins) && params.siteConfig.plugins.length > 0;

  if (params.preferSiteConfigPlugins && hasExplicitSiteConfigPlugins) {
    const normalized = new Set<string>();
    for (const raw of params.siteConfig.plugins ?? []) {
      const mapped = PLUGIN_ALIAS_MAP[raw.trim().toLowerCase()];
      if (mapped) {
        normalized.add(mapped);
      }
    }
    if (normalized.size > 0) {
      for (const id of ALWAYS_MOUNTED_OFF_BY_DEFAULT_BUILTIN_PLUGIN_IDS) {
        normalized.add(id);
      }
      return BUILTIN_SERVER_PLUGIN_IDS.filter((id) => normalized.has(id));
    }
  }

  if (params.persistedPluginIds !== undefined) {
    const normalized = new Set<string>(ALWAYS_MOUNTED_OFF_BY_DEFAULT_BUILTIN_PLUGIN_IDS);
    for (const raw of params.persistedPluginIds) {
      const mapped = PLUGIN_ALIAS_MAP[raw.trim().toLowerCase()];
      if (mapped) {
        normalized.add(mapped);
      }
    }
    return BUILTIN_SERVER_PLUGIN_IDS.filter((id) => normalized.has(id));
  }

  if (hasExplicitSiteConfigPlugins) {
    const normalized = new Set<string>();
    for (const raw of params.siteConfig.plugins ?? []) {
      const mapped = PLUGIN_ALIAS_MAP[raw.trim().toLowerCase()];
      if (mapped) {
        normalized.add(mapped);
      }
    }
    if (normalized.size > 0) {
      for (const id of ALWAYS_MOUNTED_OFF_BY_DEFAULT_BUILTIN_PLUGIN_IDS) {
        normalized.add(id);
      }
      return BUILTIN_SERVER_PLUGIN_IDS.filter((id) => normalized.has(id));
    }
  }

  return [...BUILTIN_SERVER_PLUGIN_IDS];
}

function readNonEmptyString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeGithubWorkflowPath(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return undefined;
  }
  return trimmed.includes('/') ? trimmed : `.github/workflows/${trimmed}`;
}

function instantiateBuiltinServerPlugins(
  enabledIds: readonly string[],
  env: Partial<KinloomWorkerEnv>,
  bookBackendFactory?: SelfHostedBookBackendFactory
): readonly KinloomServerPlugin[] {
  const idSet = new Set(enabledIds);
  const plugins: KinloomServerPlugin[] = [];

  if (idSet.has(BOOK_PUBLISHING_PLUGIN_ID)) {
    const ciPublishToken = env.BOOK_CI_PUBLISH_TOKEN?.trim();
    const envGithubOwner = env.BOOK_GITHUB_OWNER?.trim() ?? '';
    const envGithubRepo = env.BOOK_GITHUB_REPO?.trim() ?? '';
    const envGithubBranch = env.BOOK_GITHUB_BRANCH?.trim() ?? '';
    const envGithubToken = env.BOOK_GITHUB_TOKEN?.trim() ?? '';
    const workflowPath = normalizeGithubWorkflowPath(env.BOOK_GITHUB_WORKFLOW_FILE);

    plugins.push(
      createBookPublishingServerPlugin({
        ...(ciPublishToken ? { ciPublishToken } : {}),
        ...(bookBackendFactory
          ? {
              bookBackendFactory: ({ settings, secrets, fetchImpl }) => {
                const owner = readNonEmptyString(settings['github_owner']) || envGithubOwner;
                const repo = readNonEmptyString(settings['github_repo']) || envGithubRepo;
                const branch = readNonEmptyString(settings['github_branch']) || envGithubBranch || 'main';
                const githubToken = readNonEmptyString(secrets['github_token']) || envGithubToken || null;
                const ciPublishTokenConfigured = Boolean(
                  readNonEmptyString(secrets['book_ci_publish_token']) || ciPublishToken
                );
                return bookBackendFactory({
                  settings,
                  secrets,
                  env,
                  github: {
                    owner,
                    repo,
                    branch,
                    ...(workflowPath ? { workflowPath } : {}),
                    githubToken,
                    ciPublishTokenConfigured,
                  },
                  fetchImpl,
                });
              },
            }
          : {}),
      })
    );
  }
  if (idSet.has(RECIPES_PLUGIN_ID)) {
    plugins.push(createRecipesServerPlugin());
  }
  if (idSet.has(OPEN_FINANCE_PLUGIN_ID)) {
    plugins.push(createOpenFinancePlugin());
  }
  if (idSet.has(PAGE_VISIT_STATS_PLUGIN_ID)) {
    plugins.push(createPageVisitStatsPlugin());
  }
  if (idSet.has(WORKERS_OBSERVABILITY_PLUGIN_ID)) {
    plugins.push(
      createWorkersObservabilityPlugin(
        env.CF_WEB_ANALYTICS_TOKEN
          ? { webAnalytics: { enabled: true, token: env.CF_WEB_ANALYTICS_TOKEN } }
          : undefined
      )
    );
  }
  if (idSet.has(PRONUNCIATION_PLUGIN_ID)) {
    plugins.push(createPronunciationPlugin());
  }
  if (idSet.has(MCP_SERVER_PLUGIN_ID)) {
    plugins.push(createMcpServerPlugin());
  }
  if (idSet.has(WEEKLY_DIGEST_PLUGIN_ID)) {
    plugins.push(
      createWeeklyDigestPlugin({
        ...(env.SITE_ORIGIN ? { siteOrigin: env.SITE_ORIGIN } : {}),
        ...(env.RESEND_API_KEY ? { resendApiKey: env.RESEND_API_KEY } : {}),
        ...(env.RESEND_WEBHOOK_SECRET ? { resendWebhookSecret: env.RESEND_WEBHOOK_SECRET } : {}),
      })
    );
  }

  return plugins;
}

async function resolveRuntimeConfiguration(env: KinloomWorkerEnv): Promise<{
  readonly siteConfig: KinloomSiteConfig;
  readonly effectiveEnv: KinloomWorkerEnv;
  readonly enabledPluginIds: readonly string[];
  readonly skipPersistence: boolean;
}> {
  const persisted = await loadSiteRuntimeConfig(env.DB);

  const envConfigRaw = env.KINLOOM_SITE_CONFIG_JSON?.trim();
  if (envConfigRaw) {
    try {
      const parsed = parseKinloomConfig(JSON.parse(envConfigRaw));
      const enabledPluginIds = resolveEnabledBuiltinPluginIds({
        siteConfig: parsed,
        preferSiteConfigPlugins: true,
        ...(persisted?.workerOptions.enabledBuiltinPluginIds !== undefined
          ? { persistedPluginIds: persisted.workerOptions.enabledBuiltinPluginIds }
          : {}),
      });
      return {
        siteConfig: parsed,
        effectiveEnv: env,
        enabledPluginIds,
        skipPersistence: false,
      };
    } catch {
      // Fall through to D1 site_runtime_config or safe env fallback if malformed
    }
  }

  if (persisted) {
    const effectiveArchiveMode = env.ARCHIVE_MODE ?? persisted.workerOptions.archiveMode ?? 'private';
    const effectiveCompat =
      env.KINLOOM_COMPATIBILITY_DATE ?? persisted.workerOptions.compatibilityDate ?? undefined;
    const effectiveSiteOrigin = env.SITE_ORIGIN ?? persisted.workerOptions.siteOrigin ?? undefined;
    const effectiveEnv: KinloomWorkerEnv = {
      ...env,
      ARCHIVE_MODE: effectiveArchiveMode,
      ...(effectiveCompat !== undefined ? { KINLOOM_COMPATIBILITY_DATE: effectiveCompat } : {}),
      ...(effectiveSiteOrigin !== undefined ? { SITE_ORIGIN: effectiveSiteOrigin } : {}),
    };
    const enabledPluginIds = resolveEnabledBuiltinPluginIds({
      siteConfig: persisted.siteConfig,
      ...(persisted.workerOptions.enabledBuiltinPluginIds !== undefined
        ? { persistedPluginIds: persisted.workerOptions.enabledBuiltinPluginIds }
        : {}),
    });
    return {
      siteConfig: persisted.siteConfig,
      effectiveEnv,
      enabledPluginIds,
      skipPersistence: true,
    };
  }

  const fallbackConfig = buildFallbackSiteConfigFromEnv(env);
  return {
    siteConfig: fallbackConfig,
    effectiveEnv: env,
    enabledPluginIds: resolveEnabledBuiltinPluginIds({ siteConfig: fallbackConfig }),
    skipPersistence: true,
  };
}

/**
 * Resolves mounted built-in server plugins for `scheduled()` without constructing heavy
 * worker dependencies (`repository`, `bundleCache`, `emailSender`, `pluginDatabaseFactory`)
 * when no mounted plugin defines an `onScheduled` hook.
 */
export async function resolveMountedSelfHostedPluginsForScheduled(
  env: KinloomWorkerEnv,
  overrides?: Pick<SelfHostedWorkerOverrides, 'bookBackendFactory'>
): Promise<{
  readonly enabledPluginIds: readonly string[];
  readonly plugins: readonly KinloomServerPlugin[];
  readonly hasScheduledHooks: boolean;
}> {
  const resolved = await resolveRuntimeConfiguration(env);
  const plugins = instantiateBuiltinServerPlugins(
    resolved.enabledPluginIds,
    resolved.effectiveEnv,
    overrides?.bookBackendFactory
  );
  return {
    enabledPluginIds: resolved.enabledPluginIds,
    plugins,
    hasScheduledHooks: hasScheduledPlugins(plugins),
  };
}

const ensureSelfHostedPluginMigrations = createLazyD1PluginMigrator();

/**
 * Lazily and idempotently applies mounted plugin D1 migrations once per isolate `D1Database`
 * instance so self-updated archives create plugin tables automatically on first plugin access/activation.
 */
export async function ensureSelfHostedD1PluginMigrations(
  env: KinloomWorkerEnv,
  plugins: readonly KinloomServerPlugin[],
  clock: Clock = new SystemClock()
): Promise<boolean> {
  return ensureSelfHostedPluginMigrations(env.DB, plugins, clock);
}

async function hashSecretForFingerprint(value: string | undefined): Promise<string | null> {
  const trimmed = value?.trim();
  if (!trimmed) {
    return null;
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(trimmed));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Creates a self-contained Cloudflare Worker ES module handler (`{ fetch, scheduled }`)
 * that dynamically loads `siteConfig` and enabled built-in plugins from `KINLOOM_SITE_CONFIG_JSON`,
 * D1 `site_runtime_config`, or safe `env` defaults.
 */
export function createSelfHostedCloudflareWorker(
  overrides?: SelfHostedWorkerOverrides
): ExportedHandler<KinloomWorkerEnv> {
  let cachedFingerprint: string | null = null;
  let cachedWorker: ExportedHandler<KinloomWorkerEnv> | null = null;

  async function resolveWorkerInstance(env: KinloomWorkerEnv): Promise<{
    readonly worker: ExportedHandler<KinloomWorkerEnv>;
    readonly effectiveEnv: KinloomWorkerEnv;
  }> {
    const resolved = await resolveRuntimeConfiguration(env);
    const resendApiKeyHash = await hashSecretForFingerprint(env.RESEND_API_KEY);
    const fingerprint = JSON.stringify({
      siteConfig: resolved.siteConfig,
      plugins: resolved.enabledPluginIds,
      webAnalytics: env.CF_WEB_ANALYTICS_TOKEN ?? null,
      resendApiKeyHash,
      emailFrom: env.EMAIL_FROM?.trim() || null,
      hasSendEmailBinding: Boolean(env.SEND_EMAIL),
      hasResendWebhookSecret: Boolean(env.RESEND_WEBHOOK_SECRET?.trim()),
      hasBookCiPublishToken: Boolean(env.BOOK_CI_PUBLISH_TOKEN?.trim()),
      hasBookGithubToken: Boolean(env.BOOK_GITHUB_TOKEN?.trim()),
      bookGithubOwner: env.BOOK_GITHUB_OWNER?.trim() || null,
      bookGithubRepo: env.BOOK_GITHUB_REPO?.trim() || null,
      bookGithubBranch: env.BOOK_GITHUB_BRANCH?.trim() || null,
      bookGithubWorkflowFile: env.BOOK_GITHUB_WORKFLOW_FILE?.trim() || null,
      skipPersistence: resolved.skipPersistence,
    });

    if (!cachedWorker || cachedFingerprint !== fingerprint) {
      cachedWorker = createCloudflareWorker({
        siteConfig: resolved.siteConfig,
        plugins: instantiateBuiltinServerPlugins(
          resolved.enabledPluginIds,
          resolved.effectiveEnv,
          overrides?.bookBackendFactory
        ),
        autoBootstrapD1: overrides?.autoBootstrapD1 ?? true,
        skipRuntimeConfigPersistence: resolved.skipPersistence,
        ...(resolved.siteConfig.brand?.dynamicOg && overrides?.ogImageRasterizer !== undefined
          ? { ogImageRasterizer: overrides.ogImageRasterizer }
          : {}),
        ...(overrides?.clock !== undefined ? { clock: overrides.clock } : {}),
        ...(overrides?.siteUpdateFetch !== undefined ? { siteUpdateFetch: overrides.siteUpdateFetch } : {}),
      });
      cachedFingerprint = fingerprint;
    }

    return {
      worker: cachedWorker,
      effectiveEnv: resolved.effectiveEnv,
    };
  }

  return {
    async fetch(request: Request, env: KinloomWorkerEnv, ctx?: ExecutionContext): Promise<Response> {
      const { worker, effectiveEnv } = await resolveWorkerInstance(env);
      return worker.fetch(request, effectiveEnv, ctx);
    },
    async scheduled(
      controller: ScheduledController,
      env: KinloomWorkerEnv,
      ctx?: ExecutionContext
    ): Promise<void> {
      const { worker, effectiveEnv } = await resolveWorkerInstance(env);
      if (worker.scheduled) {
        await worker.scheduled(controller, effectiveEnv, ctx);
      }
    },
  };
}

const defaultSelfHostedWorker: ExportedHandler<KinloomWorkerEnv> = createSelfHostedCloudflareWorker();

export default defaultSelfHostedWorker;
