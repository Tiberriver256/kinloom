import {
  type BookPublishingBackend,
  type Clock,
  type KinloomSiteConfig,
  type PluginSettingScalarValue,
  parseKinloomConfig,
} from '@kinloom/core';
import type { OgImageRasterizer } from '@kinloom/server';
import {
  getRuntimeConfigWriteVersion,
  loadSiteRuntimeConfigUpdatedAt,
  type PersistedSiteRuntimeRecord,
} from './adapters/d1/runtimeConfigStore.js';
import {
  BOOK_PUBLISHING_PLUGIN_ID,
  BUILTIN_SERVER_PLUGIN_IDS,
  createBookPublishingServerPlugin,
  createCloudflareWorker,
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
import type { D1Database } from './types.js';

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
  /** Isolate-level TTL (ms) for caching D1 `site_runtime_config` reads (default: 30,000 ms). */
  readonly runtimeConfigCacheTtlMs?: number;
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

interface CachedPersistedConfigEntry {
  readonly db: D1Database;
  readonly writeVersion: number;
  readonly loadedAtMs: number;
  readonly record: PersistedSiteRuntimeRecord | null;
}

interface EnvConfigSnapshot {
  readonly db: D1Database;
  readonly persisted: PersistedSiteRuntimeRecord | null;
  readonly envConfigRaw: string;
  readonly archiveMode: string | undefined;
  readonly compatibilityDate: string | undefined;
  readonly siteOrigin: string | undefined;
  readonly scriptName: string | undefined;
  readonly webAnalytics: string | null;
  readonly resendApiKey: string | null;
  readonly emailFrom: string | null;
  readonly hasSendEmailBinding: boolean;
  readonly hasResendWebhookSecret: boolean;
  readonly hasBookCiPublishToken: boolean;
  readonly hasBookGithubToken: boolean;
  readonly bookGithubOwner: string | null;
  readonly bookGithubRepo: string | null;
  readonly bookGithubBranch: string | null;
  readonly bookGithubWorkflowFile: string | null;
}

function captureEnvConfigSnapshot(
  env: KinloomWorkerEnv,
  persisted: PersistedSiteRuntimeRecord | null
): EnvConfigSnapshot {
  return {
    db: env.DB,
    persisted,
    envConfigRaw: env.KINLOOM_SITE_CONFIG_JSON?.trim() ?? '',
    archiveMode: env.ARCHIVE_MODE,
    compatibilityDate: env.KINLOOM_COMPATIBILITY_DATE,
    siteOrigin: env.SITE_ORIGIN,
    scriptName: env.CLOUDFLARE_WORKER_SCRIPT_NAME,
    webAnalytics: env.CF_WEB_ANALYTICS_TOKEN ?? null,
    resendApiKey: env.RESEND_API_KEY?.trim() || null,
    emailFrom: env.EMAIL_FROM?.trim() || null,
    hasSendEmailBinding: Boolean(env.SEND_EMAIL),
    hasResendWebhookSecret: Boolean(env.RESEND_WEBHOOK_SECRET?.trim()),
    hasBookCiPublishToken: Boolean(env.BOOK_CI_PUBLISH_TOKEN?.trim()),
    hasBookGithubToken: Boolean(env.BOOK_GITHUB_TOKEN?.trim()),
    bookGithubOwner: env.BOOK_GITHUB_OWNER?.trim() || null,
    bookGithubRepo: env.BOOK_GITHUB_REPO?.trim() || null,
    bookGithubBranch: env.BOOK_GITHUB_BRANCH?.trim() || null,
    bookGithubWorkflowFile: env.BOOK_GITHUB_WORKFLOW_FILE?.trim() || null,
  };
}

function envConfigSnapshotsEqual(a: EnvConfigSnapshot, b: EnvConfigSnapshot): boolean {
  return (
    a.db === b.db &&
    a.persisted === b.persisted &&
    a.envConfigRaw === b.envConfigRaw &&
    a.archiveMode === b.archiveMode &&
    a.compatibilityDate === b.compatibilityDate &&
    a.siteOrigin === b.siteOrigin &&
    a.scriptName === b.scriptName &&
    a.webAnalytics === b.webAnalytics &&
    a.resendApiKey === b.resendApiKey &&
    a.emailFrom === b.emailFrom &&
    a.hasSendEmailBinding === b.hasSendEmailBinding &&
    a.hasResendWebhookSecret === b.hasResendWebhookSecret &&
    a.hasBookCiPublishToken === b.hasBookCiPublishToken &&
    a.hasBookGithubToken === b.hasBookGithubToken &&
    a.bookGithubOwner === b.bookGithubOwner &&
    a.bookGithubRepo === b.bookGithubRepo &&
    a.bookGithubBranch === b.bookGithubBranch &&
    a.bookGithubWorkflowFile === b.bookGithubWorkflowFile
  );
}

function resolveRuntimeConfigurationFromPersisted(
  env: KinloomWorkerEnv,
  persisted: PersistedSiteRuntimeRecord | null,
  parsedEnvConfig: KinloomSiteConfig | null
): {
  readonly siteConfig: KinloomSiteConfig;
  readonly effectiveEnv: KinloomWorkerEnv;
  readonly enabledPluginIds: readonly string[];
  readonly skipPersistence: boolean;
} {
  if (parsedEnvConfig) {
    const enabledPluginIds = resolveEnabledBuiltinPluginIds({
      siteConfig: parsedEnvConfig,
      preferSiteConfigPlugins: true,
      ...(persisted?.workerOptions.enabledBuiltinPluginIds !== undefined
        ? { persistedPluginIds: persisted.workerOptions.enabledBuiltinPluginIds }
        : {}),
    });
    return {
      siteConfig: parsedEnvConfig,
      effectiveEnv: env,
      enabledPluginIds,
      skipPersistence: false,
    };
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

const DEFAULT_RUNTIME_CONFIG_CACHE_TTL_MS = 30_000;

function parseEnvCacheTtlMs(raw: string | undefined): number | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return undefined;
  }
  return Math.max(0, parsed);
}

/**
 * Creates a self-contained Cloudflare Worker ES module handler (`{ fetch, scheduled }`)
 * that dynamically loads `siteConfig` and enabled built-in plugins from `KINLOOM_SITE_CONFIG_JSON`,
 * D1 `site_runtime_config`, or safe `env` defaults.
 */
export function createSelfHostedCloudflareWorker(
  overrides?: SelfHostedWorkerOverrides
): ExportedHandler<KinloomWorkerEnv> {
  const overrideCacheTtlMs =
    typeof overrides?.runtimeConfigCacheTtlMs === 'number' &&
    Number.isFinite(overrides.runtimeConfigCacheTtlMs)
      ? Math.max(0, overrides.runtimeConfigCacheTtlMs)
      : undefined;

  let cachedPersisted: CachedPersistedConfigEntry | null = null;
  let cachedEnvJsonRaw: string | null = null;
  let cachedParsedEnvConfig: KinloomSiteConfig | null = null;
  let cachedSnapshot: EnvConfigSnapshot | null = null;
  let cachedWorker: ExportedHandler<KinloomWorkerEnv> | null = null;
  let cachedPersistedOverrides: {
    readonly archiveMode: KinloomWorkerEnv['ARCHIVE_MODE'];
    readonly compatibilityDate: string | undefined;
    readonly siteOrigin: string | undefined;
    readonly applyPersistedEnv: boolean;
  } | null = null;

  function resolveEffectiveEnvFast(env: KinloomWorkerEnv): KinloomWorkerEnv {
    if (!cachedPersistedOverrides?.applyPersistedEnv) {
      return env;
    }
    return {
      ...env,
      ...(cachedPersistedOverrides.archiveMode !== undefined
        ? { ARCHIVE_MODE: cachedPersistedOverrides.archiveMode }
        : {}),
      ...(cachedPersistedOverrides.compatibilityDate !== undefined
        ? { KINLOOM_COMPATIBILITY_DATE: cachedPersistedOverrides.compatibilityDate }
        : {}),
      ...(cachedPersistedOverrides.siteOrigin !== undefined
        ? { SITE_ORIGIN: cachedPersistedOverrides.siteOrigin }
        : {}),
    };
  }

  async function loadPersistedConfigCached(
    db: D1Database,
    effectiveCacheTtlMs: number
  ): Promise<PersistedSiteRuntimeRecord | null> {
    const writeVersion = getRuntimeConfigWriteVersion(db);
    const nowMs = Date.now();
    if (
      cachedPersisted !== null &&
      cachedPersisted.db === db &&
      cachedPersisted.writeVersion === writeVersion
    ) {
      if (effectiveCacheTtlMs > 0 && nowMs - cachedPersisted.loadedAtMs < effectiveCacheTtlMs) {
        return cachedPersisted.record;
      }
      // After TTL expiry (or when TTL is 0), probe only the 24-byte `updated_at` scalar instead of
      // transferring, JSON.parsing, and Zod-validating `site_config_json` if unchanged.
      if (cachedPersisted.record !== null && cachedPersisted.record.updatedAt.length > 0) {
        const remoteUpdatedAt = await loadSiteRuntimeConfigUpdatedAt(db);
        if (remoteUpdatedAt !== null && remoteUpdatedAt === cachedPersisted.record.updatedAt) {
          cachedPersisted = {
            ...cachedPersisted,
            loadedAtMs: nowMs,
          };
          return cachedPersisted.record;
        }
      }
    }
    // Execute independently per request; never share I/O Promises across requests (Cloudflare Error 1101).
    const record = await loadSiteRuntimeConfig(db);
    cachedPersisted = {
      db,
      writeVersion: getRuntimeConfigWriteVersion(db),
      loadedAtMs: nowMs,
      record,
    };
    return record;
  }

  function parseEnvConfigCached(envConfigRaw: string): KinloomSiteConfig | null {
    if (!envConfigRaw) {
      return null;
    }
    if (cachedEnvJsonRaw === envConfigRaw) {
      return cachedParsedEnvConfig;
    }
    let parsed: KinloomSiteConfig | null = null;
    try {
      parsed = parseKinloomConfig(JSON.parse(envConfigRaw));
    } catch {
      parsed = null;
    }
    cachedEnvJsonRaw = envConfigRaw;
    cachedParsedEnvConfig = parsed;
    return parsed;
  }

  async function resolveWorkerInstance(
    env: KinloomWorkerEnv,
    options?: { readonly bypassTtl?: boolean }
  ): Promise<{
    readonly worker: ExportedHandler<KinloomWorkerEnv>;
    readonly effectiveEnv: KinloomWorkerEnv;
  }> {
    const envConfigRaw = env.KINLOOM_SITE_CONFIG_JSON?.trim() ?? '';
    const parsedEnvConfig = parseEnvConfigCached(envConfigRaw);
    // When KINLOOM_SITE_CONFIG_JSON explicitly configures plugins, D1 site_runtime_config cannot
    // override siteConfig or plugins, so avoid querying D1 completely.
    const canSkipPersistedQuery = Boolean(parsedEnvConfig && parsedEnvConfig.plugins !== undefined);
    const effectiveCacheTtlMs = options?.bypassTtl
      ? 0
      : (overrideCacheTtlMs ??
        parseEnvCacheTtlMs(env.KINLOOM_RUNTIME_CONFIG_CACHE_TTL_MS) ??
        DEFAULT_RUNTIME_CONFIG_CACHE_TTL_MS);
    const persisted = canSkipPersistedQuery
      ? null
      : await loadPersistedConfigCached(env.DB, effectiveCacheTtlMs);
    const snapshot = captureEnvConfigSnapshot(env, persisted);

    if (cachedWorker && cachedSnapshot && envConfigSnapshotsEqual(cachedSnapshot, snapshot)) {
      return {
        worker: cachedWorker,
        effectiveEnv: resolveEffectiveEnvFast(env),
      };
    }

    const resolved = resolveRuntimeConfigurationFromPersisted(env, persisted, parsedEnvConfig);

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
    cachedSnapshot = snapshot;
    cachedPersistedOverrides =
      !parsedEnvConfig && persisted
        ? {
            applyPersistedEnv: true,
            archiveMode: resolved.effectiveEnv.ARCHIVE_MODE,
            compatibilityDate: resolved.effectiveEnv.KINLOOM_COMPATIBILITY_DATE,
            siteOrigin: resolved.effectiveEnv.SITE_ORIGIN,
          }
        : {
            applyPersistedEnv: false,
            archiveMode: undefined,
            compatibilityDate: undefined,
            siteOrigin: undefined,
          };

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
      const { worker, effectiveEnv } = await resolveWorkerInstance(env, { bypassTtl: true });
      if (worker.scheduled) {
        await worker.scheduled(controller, effectiveEnv, ctx);
      }
    },
  };
}

const defaultSelfHostedWorker: ExportedHandler<KinloomWorkerEnv> = createSelfHostedCloudflareWorker();

export default defaultSelfHostedWorker;
