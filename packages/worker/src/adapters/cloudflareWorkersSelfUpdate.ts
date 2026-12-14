import {
  type Clock,
  DEFAULT_ALLOWED_RELEASE_ORIGINS,
  type KinloomSiteConfig,
  type PluginSettingsStore,
  type SiteUpdateCheckpoint,
  type SiteUpdateReleaseInfo,
  verifyReleaseSafety,
} from '@kinloom/core';
import type { D1Database, KinloomWorkerEnv, R2Bucket } from '../types.js';
import {
  ensureSiteUpdateCheckpointsWorkerVersionColumn,
  loadSiteRuntimeConfig,
  type PersistedWorkerRuntimeOptions,
  persistSiteRuntimeConfig,
} from './d1/runtimeConfigStore.js';

export interface D1SiteUpdateApplyHook {
  getCurrentWorkerVersionId?(): Promise<string | null>;
  runMigrations?(params: {
    readonly migrations: readonly string[];
    readonly release: SiteUpdateReleaseInfo | null;
  }): Promise<{ readonly ok: boolean; readonly detail: string }>;
  applyRelease(params: {
    readonly release: SiteUpdateReleaseInfo;
    readonly checkpoint: SiteUpdateCheckpoint | null;
  }): Promise<{ readonly ok: boolean; readonly detail: string }>;
  verifyPostUpdateHealth(targetVersion: string): Promise<{ readonly ok: boolean; readonly detail: string }>;
  rollbackToCheckpoint(params: {
    readonly checkpoint: SiteUpdateCheckpoint;
    readonly restoreDataSnapshot: boolean;
  }): Promise<{ readonly ok: boolean; readonly detail: string }>;
}

export const SITE_UPDATE_SETTINGS_PLUGIN_ID = 'site-updates';

export const CLOUDFLARE_WORKERS_SECRET_KEYS = {
  accountId: 'cloudflare_account_id',
  scriptName: 'cloudflare_worker_script_name',
  apiToken: 'cloudflare_workers_api_token',
  deployHookUrl: 'site_update_deploy_hook_url',
} as const;

export const DEFAULT_CLOUDFLARE_API_BASE = 'https://api.cloudflare.com/client/v4';
export const DEFAULT_WORKER_COMPATIBILITY_DATE = '2026-03-24';

const NON_ASSET_KEEP_BINDING_TYPES = [
  'd1',
  'r2_bucket',
  'send_email',
  'secret_text',
  'secret_key',
  'plain_text',
  'json',
  'kv_namespace',
  'service',
  'durable_object_namespace',
  'queue',
  'analytics_engine',
  'browser',
  'ai',
] as const;

const LEGACY_KEEP_BINDING_TYPES = ['assets', ...NON_ASSET_KEEP_BINDING_TYPES] as const;

export interface CloudflareWorkersCredentials {
  readonly accountId: string;
  readonly scriptName: string;
  readonly apiToken: string;
}

export interface ReleaseMigrationEntry {
  readonly name: string;
  readonly sha256: string;
  readonly sql: string;
}

export interface ReleaseMigrationsManifest {
  readonly version: string;
  readonly tag: string;
  readonly migrations: readonly ReleaseMigrationEntry[];
}

export interface ReleaseSpaAssetEntry {
  readonly path: string;
  readonly hash: string;
  readonly size: number;
  readonly content_type: string;
  readonly sha256: string;
  readonly content_base64: string;
}

export interface ReleaseSpaAssetsManifest {
  readonly schema_version?: number;
  readonly version: string;
  readonly tag: string;
  readonly files: readonly ReleaseSpaAssetEntry[];
}

export interface CloudflareWorkersSelfUpdateOptions {
  readonly db: D1Database;
  readonly bucket: R2Bucket;
  readonly clock: Clock;
  readonly currentVersion: string;
  readonly credentials: CloudflareWorkersCredentials;
  readonly healthCheckOrigin: string;
  readonly releaseRepo?: string;
  readonly compatibilityDate?: string;
  readonly apiBaseUrl?: string;
  readonly allowedReleaseOrigins?: readonly string[];
  readonly fetchImpl?: typeof fetch;
  readonly siteConfig?: KinloomSiteConfig;
  readonly persistedWorkerOptions?: PersistedWorkerRuntimeOptions;
  readonly customServerPluginIds?: readonly string[];
  readonly allowCustomPluginOverwrite?: boolean;
}

export interface WebhookSiteUpdateDeployHookOptions {
  readonly deployHookUrl: string;
  readonly healthCheckOrigin: string;
  readonly fetchImpl?: typeof fetch;
  readonly fallbackRollbackHook?: Pick<
    D1SiteUpdateApplyHook,
    'getCurrentWorkerVersionId' | 'runMigrations' | 'rollbackToCheckpoint'
  >;
}

interface CloudflareApiEnvelope<T> {
  readonly success?: boolean;
  readonly result?: T;
  readonly errors?: ReadonlyArray<{ readonly code?: number; readonly message?: string }>;
}

interface CloudflareDeploymentsResult {
  readonly deployments?: ReadonlyArray<{
    readonly id?: string;
    readonly versions?: ReadonlyArray<{
      readonly version_id?: string;
      readonly percentage?: number;
    }>;
  }>;
}

interface CloudflareAssetsUploadSessionResult {
  readonly jwt?: string;
  readonly buckets?: ReadonlyArray<ReadonlyArray<string>>;
}

interface CloudflareAssetsBucketUploadResult {
  readonly jwt?: string;
}

function cleanOptionalString(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Ensures Worker `compatibility_date` is at least `2026-03-24` (required for `env.BROWSER.quickAction`),
 * preserving any newer `YYYY-MM-DD` date configured by the deployment.
 */
export function resolveWorkerCompatibilityDate(candidate: string | null | undefined): string {
  const cleaned = cleanOptionalString(candidate);
  if (cleaned && /^\d{4}-\d{2}-\d{2}$/.test(cleaned) && cleaned > DEFAULT_WORKER_COMPATIBILITY_DATE) {
    return cleaned;
  }
  return DEFAULT_WORKER_COMPATIBILITY_DATE;
}

function posixExtensionWithoutDot(assetPath: string): string {
  const lastSlash = assetPath.lastIndexOf('/');
  const base = lastSlash === -1 ? assetPath : assetPath.slice(lastSlash + 1);
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0) {
    return '';
  }
  return base.slice(dotIdx + 1);
}

/**
 * Computes Cloudflare Workers Direct Upload's exact 32-hex asset hash:
 * `SHA256(base64Content + extensionWithoutLeadingDot).slice(0, 32)`.
 */
export async function computeCloudflareAssetHash(contentBase64: string, assetPath: string): Promise<string> {
  const ext = posixExtensionWithoutDot(assetPath);
  const fullSha = await computeSha256Hex(`${contentBase64}${ext}`);
  return fullSha.slice(0, 32);
}

/**
 * Resolves Cloudflare Workers Versions API credentials from encrypted `plugin_setting_secrets`
 * (falling back to Worker env vars). Requires zero GitHub write tokens.
 */
export async function resolveCloudflareWorkersCredentials(
  env: Partial<KinloomWorkerEnv>,
  pluginSettingsStore?: PluginSettingsStore
): Promise<CloudflareWorkersCredentials | null> {
  const getSecret = pluginSettingsStore?.getSecretValue?.bind(pluginSettingsStore);
  const [secretAccountId, secretScriptName, secretApiToken] = getSecret
    ? await Promise.all([
        getSecret(SITE_UPDATE_SETTINGS_PLUGIN_ID, CLOUDFLARE_WORKERS_SECRET_KEYS.accountId),
        getSecret(SITE_UPDATE_SETTINGS_PLUGIN_ID, CLOUDFLARE_WORKERS_SECRET_KEYS.scriptName),
        getSecret(SITE_UPDATE_SETTINGS_PLUGIN_ID, CLOUDFLARE_WORKERS_SECRET_KEYS.apiToken),
      ])
    : [null, null, null];

  const accountId = cleanOptionalString(secretAccountId) ?? cleanOptionalString(env.CLOUDFLARE_ACCOUNT_ID);
  const scriptName =
    cleanOptionalString(secretScriptName) ?? cleanOptionalString(env.CLOUDFLARE_WORKER_SCRIPT_NAME);
  const apiToken =
    cleanOptionalString(secretApiToken) ?? cleanOptionalString(env.CLOUDFLARE_WORKERS_API_TOKEN);

  if (!accountId || !scriptName || !apiToken) {
    return null;
  }
  return { accountId, scriptName, apiToken };
}

/**
 * Resolves an optional repository build/deploy webhook URL (Option A escape hatch for sites
 * with custom third-party server plugins) from encrypted secrets or `KINLOOM_DEPLOY_HOOK_URL`.
 */
export async function resolveSiteUpdateDeployHookUrl(
  env: Partial<KinloomWorkerEnv>,
  pluginSettingsStore?: PluginSettingsStore
): Promise<string | null> {
  const getSecret = pluginSettingsStore?.getSecretValue?.bind(pluginSettingsStore);
  const secretUrl = getSecret
    ? await getSecret(SITE_UPDATE_SETTINGS_PLUGIN_ID, CLOUDFLARE_WORKERS_SECRET_KEYS.deployHookUrl)
    : null;
  const candidate = cleanOptionalString(secretUrl) ?? cleanOptionalString(env.KINLOOM_DEPLOY_HOOK_URL);
  if (!candidate) {
    return null;
  }
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export async function computeSha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function isAllowedReleaseUrl(
  rawUrl: string,
  allowedOrigins: readonly string[] = DEFAULT_ALLOWED_RELEASE_ORIGINS
): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' && allowedOrigins.includes(parsed.origin);
  } catch {
    return false;
  }
}

const ALLOWED_ADDITIVE_STATEMENT_PATTERNS: readonly RegExp[] = [
  /^CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+/i,
  /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\s+/i,
  /^ALTER\s+TABLE\s+[A-Za-z0-9_"`]+\s+ADD\s+(?:COLUMN\s+)?/i,
];

/**
 * Validates that a D1 migration SQL script contains only backward-compatible additive
 * statements (`CREATE TABLE IF NOT EXISTS`, `CREATE [UNIQUE] INDEX IF NOT EXISTS`,
 * or `ALTER TABLE ... ADD COLUMN`). Blocks destructive DDL/DML to guarantee safe rollbacks.
 */
export function validateAdditiveMigrationSql(
  sqlScript: string
):
  | { readonly ok: true; readonly statements: readonly string[] }
  | { readonly ok: false; readonly reason: string } {
  const withoutComments = sqlScript
    .split('\n')
    .map((line) => (line.trimStart().startsWith('--') ? '' : line))
    .join('\n');

  const statements = withoutComments
    .split(';')
    .map((stmt) => stmt.trim())
    .filter((stmt) => stmt.length > 0);

  if (statements.length === 0) {
    return { ok: false, reason: 'Migration SQL contains no executable statements.' };
  }

  for (const stmt of statements) {
    if (!ALLOWED_ADDITIVE_STATEMENT_PATTERNS.some((pattern) => pattern.test(stmt))) {
      return {
        ok: false,
        reason: `Rejected non-additive SQL statement in migration: "${stmt.slice(0, 60)}"`,
      };
    }
  }

  return { ok: true, statements };
}

function formatCloudflareError(
  action: string,
  status: number,
  envelope: CloudflareApiEnvelope<unknown> | null
): string {
  const firstMsg = envelope?.errors?.[0]?.message;
  return firstMsg
    ? `Cloudflare API ${action} failed (HTTP ${status}): ${firstMsg}`
    : `Cloudflare API ${action} failed with HTTP ${status}.`;
}

async function probeHealthEndpoint(
  fetchImpl: typeof fetch,
  healthCheckOrigin: string,
  targetVersion: string
): Promise<{ readonly ok: boolean; readonly detail: string }> {
  const healthUrl = `${healthCheckOrigin.replace(/\/+$/, '')}/api/health`;
  try {
    const res = await fetchImpl(healthUrl, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        'cache-control': 'no-store',
      },
    });
    if (!res.ok) {
      return {
        ok: false,
        detail: `Post-update health probe ${healthUrl} returned HTTP ${res.status} for v${targetVersion}.`,
      };
    }
    const contentType = res.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      const body = (await res.json()) as { status?: string; ok?: boolean };
      if (body.ok === false || (typeof body.status === 'string' && body.status !== 'ok')) {
        return {
          ok: false,
          detail: `Post-update health probe reported unhealthy status "${body.status ?? 'false'}" for v${targetVersion}.`,
        };
      }
    }
    return {
      ok: true,
      detail: `Post-update health probe ${healthUrl} passed for Kinloom v${targetVersion}.`,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      detail: `Post-update health probe ${healthUrl} failed for v${targetVersion}: ${msg}`,
    };
  }
}

/**
 * Option A escape hatch for downstream repositories with custom third-party server plugins:
 * triggers an HTTPS build-and-deploy webhook (Cloudflare Workers Builds / GitHub Actions dispatch)
 * while retaining instant Workers Versions API rollback when credentials are available.
 */
export function createWebhookSiteUpdateDeployHook(
  options: WebhookSiteUpdateDeployHookOptions
): D1SiteUpdateApplyHook {
  const fetchFn = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const fallback = options.fallbackRollbackHook;
  const fallbackGetVer = fallback?.getCurrentWorkerVersionId?.bind(fallback);
  const fallbackRunMig = fallback?.runMigrations?.bind(fallback);
  return {
    ...(fallbackGetVer ? { getCurrentWorkerVersionId: () => fallbackGetVer() } : {}),
    ...(fallbackRunMig ? { runMigrations: (params) => fallbackRunMig(params) } : {}),
    async applyRelease({ release, checkpoint }) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(options.deployHookUrl);
      } catch {
        return { ok: false, detail: 'Configured siteUpdateDeployHook URL is malformed.' };
      }
      if (parsedUrl.protocol !== 'https:') {
        return { ok: false, detail: 'Configured siteUpdateDeployHook URL must use HTTPS.' };
      }
      try {
        const res = await fetchFn(parsedUrl.toString(), {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'user-agent': 'kinloom-site-updater',
          },
          body: JSON.stringify({
            event: 'kinloom.site_update',
            version: release.version,
            tag: release.tag,
            checkpoint_id: checkpoint?.checkpoint_id ?? null,
          }),
        });
        if (!res.ok) {
          return {
            ok: false,
            detail: `Custom deploy hook returned HTTP ${res.status} for v${release.version}.`,
          };
        }
        return {
          ok: true,
          detail: `Triggered custom repository build/deploy hook for Kinloom v${release.version}.`,
        };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return {
          ok: false,
          detail: `Custom deploy hook request failed for v${release.version}: ${msg}`,
        };
      }
    },
    verifyPostUpdateHealth(targetVersion) {
      return probeHealthEndpoint(fetchFn, options.healthCheckOrigin, targetVersion);
    },
    async rollbackToCheckpoint(params) {
      if (fallback) {
        return fallback.rollbackToCheckpoint(params);
      }
      return {
        ok: false,
        detail:
          'No Cloudflare Workers Versions API credentials configured to automatically redeploy previous checkpoint.',
      };
    },
  };
}

/**
 * Built-in Cloudflare Workers Direct Upload (Assets + Versions + Deployments API) self-update adapter.
 *
 * Implements the verified in-place upgrade pipeline:
 * 1) Verify: HTTPS + allowlisted origin + SHA-256 digests + SLSA provenance via `verifyReleaseSafety`.
 * 2) Checkpoint & Runtime Persistence: Captures active Worker Version ID, heals `0.95.x`–`0.97.x`
 *    `worker_version_id` schema column, and persists `siteConfig` + enabled built-in plugins into D1 `site_runtime_config`.
 * 3) Migrate: Applies verified additive (`IF NOT EXISTS`) D1 SQL migrations directly against `env.DB`.
 * 4) Upload SPA Assets & Worker Version: Uploads static SPA assets via `/assets-upload-session` +
 *    `/workers/assets/upload?base64=true`, then uploads the bundled Worker via `/versions` preserving
 *    `run_worker_first: true`, `ASSETS`, D1, R2, Email, Browser, and Secret bindings, and promotes via `/deployments`.
 * 5) Health Probe & Auto-Rollback: Probes `/api/health`; on failure, redeploys the checkpoint's previous Version ID.
 */
export class CloudflareWorkersSelfUpdateAdapter implements D1SiteUpdateApplyHook {
  private readonly db: D1Database;
  private readonly bucket: R2Bucket;
  private readonly clock: Clock;
  private readonly currentVersion: string;
  private readonly credentials: CloudflareWorkersCredentials;
  private readonly healthCheckOrigin: string;
  private readonly releaseRepo: string;
  private readonly compatibilityDate: string;
  private readonly apiBaseUrl: string;
  private readonly allowedReleaseOrigins: readonly string[];
  private readonly fetchImpl: typeof fetch;
  private readonly siteConfig: KinloomSiteConfig | undefined;
  private readonly persistedWorkerOptions: PersistedWorkerRuntimeOptions | undefined;
  private readonly customServerPluginIds: readonly string[];
  private readonly allowCustomPluginOverwrite: boolean;

  constructor(options: CloudflareWorkersSelfUpdateOptions) {
    this.db = options.db;
    this.bucket = options.bucket;
    this.clock = options.clock;
    this.currentVersion = options.currentVersion;
    this.credentials = options.credentials;
    this.healthCheckOrigin = options.healthCheckOrigin.replace(/\/+$/, '');
    this.releaseRepo = options.releaseRepo ?? 'Tiberriver256/kinloom';
    this.compatibilityDate = resolveWorkerCompatibilityDate(options.compatibilityDate);
    this.apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_CLOUDFLARE_API_BASE).replace(/\/+$/, '');
    this.allowedReleaseOrigins = options.allowedReleaseOrigins ?? DEFAULT_ALLOWED_RELEASE_ORIGINS;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.siteConfig = options.siteConfig;
    this.persistedWorkerOptions = options.persistedWorkerOptions;
    this.customServerPluginIds = options.customServerPluginIds ? [...options.customServerPluginIds] : [];
    this.allowCustomPluginOverwrite = Boolean(options.allowCustomPluginOverwrite);
  }

  private accountApiUrl(suffix: string): string {
    const account = encodeURIComponent(this.credentials.accountId);
    return `${this.apiBaseUrl}/accounts/${account}${suffix}`;
  }

  private scriptApiUrl(suffix: string): string {
    const script = encodeURIComponent(this.credentials.scriptName);
    return this.accountApiUrl(`/workers/scripts/${script}${suffix}`);
  }

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      authorization: `Bearer ${this.credentials.apiToken}`,
      ...extra,
    };
  }

  async getCurrentWorkerVersionId(): Promise<string | null> {
    try {
      const fetchFn = this.fetchImpl;
      const res = await fetchFn(this.scriptApiUrl('/deployments'), {
        method: 'GET',
        headers: this.authHeaders(),
      });
      if (!res.ok) {
        return null;
      }
      const envelope = (await res.json()) as CloudflareApiEnvelope<CloudflareDeploymentsResult>;
      const deployments = envelope.result?.deployments ?? [];
      const latest = deployments[0];
      const versions = latest?.versions ?? [];
      if (versions.length === 0) {
        return null;
      }
      const primary = [...versions].sort((a, b) => (b.percentage ?? 0) - (a.percentage ?? 0))[0];
      return cleanOptionalString(primary?.version_id);
    } catch {
      return null;
    }
  }

  async runMigrations(params: {
    readonly migrations: readonly string[];
    readonly release: SiteUpdateReleaseInfo | null;
  }): Promise<{ readonly ok: boolean; readonly detail: string }> {
    await ensureSiteUpdateCheckpointsWorkerVersionColumn(this.db);

    if (params.migrations.length === 0) {
      return { ok: true, detail: 'No database schema migrations required for this release.' };
    }
    if (!params.release) {
      return { ok: false, detail: 'Cannot apply bundled migrations without release metadata.' };
    }

    const migrationsUrl =
      params.release.migrations_url ??
      `https://github.com/${this.releaseRepo}/releases/download/${params.release.tag}/kinloom-migrations-${params.release.tag}.json`;

    if (!isAllowedReleaseUrl(migrationsUrl, this.allowedReleaseOrigins)) {
      return { ok: false, detail: `Untrusted migrations manifest URL: ${migrationsUrl}` };
    }

    const fetchFn = this.fetchImpl;
    const res = await fetchFn(migrationsUrl, {
      headers: { 'user-agent': 'kinloom-site-updater' },
    });
    if (!res.ok) {
      return {
        ok: false,
        detail: `Failed to fetch bundled migrations manifest (HTTP ${res.status}).`,
      };
    }
    if (res.url && !isAllowedReleaseUrl(res.url, this.allowedReleaseOrigins)) {
      return {
        ok: false,
        detail: `Untrusted redirected migrations manifest URL: ${res.url}`,
      };
    }

    const manifest = (await res.json()) as Partial<ReleaseMigrationsManifest>;
    const entries = Array.isArray(manifest.migrations) ? manifest.migrations : [];
    const byName = new Map(entries.map((entry) => [entry.name, entry]));

    let hasD1MigrationsLedger = false;
    try {
      const ledgerTable = await this.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'd1_migrations'")
        .first<{ name?: unknown }>();
      hasD1MigrationsLedger = typeof ledgerTable?.name === 'string';
    } catch {
      hasD1MigrationsLedger = false;
    }

    for (const migrationName of params.migrations) {
      const entry = byName.get(migrationName);
      if (!entry) {
        return {
          ok: false,
          detail: `Bundled migration "${migrationName}" was not found in migrations manifest.`,
        };
      }
      const actualSha = await computeSha256Hex(entry.sql);
      if (actualSha.toLowerCase() !== entry.sha256.toLowerCase()) {
        return {
          ok: false,
          detail: `SHA-256 mismatch for bundled migration "${migrationName}".`,
        };
      }
      const validated = validateAdditiveMigrationSql(entry.sql);
      if (!validated.ok) {
        return {
          ok: false,
          detail: `Migration "${migrationName}" rejected: ${validated.reason}`,
        };
      }

      for (const stmt of validated.statements) {
        try {
          await this.db.prepare(stmt).run();
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          if (/^ALTER\s+TABLE\s+/i.test(stmt) && msg.toLowerCase().includes('duplicate column name')) {
            continue;
          }
          return {
            ok: false,
            detail: `Failed applying migration "${migrationName}": ${msg}`,
          };
        }
      }

      if (hasD1MigrationsLedger) {
        const existingLedgerRow = await this.db
          .prepare('SELECT name FROM d1_migrations WHERE name = ? LIMIT 1')
          .bind(migrationName)
          .first<{ name?: unknown }>();
        if (!existingLedgerRow) {
          await this.db
            .prepare('INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES (?, ?)')
            .bind(migrationName, this.clock.now().toISOString())
            .run();
        }
      }
    }

    return {
      ok: true,
      detail: `Applied ${params.migrations.length} verified additive D1 migration(s): ${params.migrations.join(', ')}.`,
    };
  }

  private async verifyProvenanceAttestation(
    provenanceUrl: string,
    expectedSha256?: string | readonly string[]
  ): Promise<{
    readonly ok: boolean;
    readonly detail: string;
  }> {
    const fetchFn = this.fetchImpl;
    const res = await fetchFn(provenanceUrl, {
      headers: { 'user-agent': 'kinloom-site-updater' },
    });
    if (!res.ok) {
      return {
        ok: false,
        detail: `Failed to fetch SLSA provenance bundle (HTTP ${res.status}).`,
      };
    }
    if (res.url && !isAllowedReleaseUrl(res.url, this.allowedReleaseOrigins)) {
      return {
        ok: false,
        detail: `Untrusted redirected SLSA provenance URL: ${res.url}`,
      };
    }
    const body = (await res.text()).trim();
    const lines = body
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length === 0) {
      return { ok: false, detail: 'SLSA provenance bundle is empty.' };
    }

    const expectedList = (
      Array.isArray(expectedSha256) ? expectedSha256 : expectedSha256 !== undefined ? [expectedSha256] : []
    )
      .map((digest) => digest.trim().toLowerCase())
      .filter((digest) => digest.length > 0);

    const matchedDigests = new Set<string>();
    let validLineCount = 0;
    let hasUnconstrainedLegacyLine = false;
    let lastFailureDetail: string | null = null;

    const extractSubjectDigests = (subjects: unknown): string[] => {
      if (!Array.isArray(subjects)) {
        return [];
      }
      return subjects
        .map((subj) => {
          if (typeof subj !== 'object' || subj === null || Array.isArray(subj)) {
            return null;
          }
          const digest = (subj as Record<string, unknown>)['digest'];
          if (typeof digest !== 'object' || digest === null || Array.isArray(digest)) {
            return null;
          }
          const sha = (digest as Record<string, unknown>)['sha256'];
          return typeof sha === 'string' ? sha.trim().toLowerCase() : null;
        })
        .filter((sha): sha is string => sha !== null);
    };

    for (const line of lines) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        lastFailureDetail = 'SLSA provenance bundle contains malformed JSON.';
        continue;
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        lastFailureDetail = 'SLSA provenance bundle is not a valid JSONL attestation.';
        continue;
      }

      const record = parsed as Record<string, unknown>;
      const dsseEnvelope = record['dsseEnvelope'];
      const rawDssePayload =
        typeof dsseEnvelope === 'object' &&
        dsseEnvelope !== null &&
        !Array.isArray(dsseEnvelope) &&
        typeof (dsseEnvelope as Record<string, unknown>)['payload'] === 'string'
          ? ((dsseEnvelope as Record<string, unknown>)['payload'] as string)
          : typeof record['payload'] === 'string'
            ? record['payload']
            : null;

      if (rawDssePayload !== null) {
        let decodedStatement: unknown;
        try {
          const binary = atob(rawDssePayload);
          const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
          decodedStatement = JSON.parse(new TextDecoder().decode(bytes));
        } catch {
          lastFailureDetail = 'SLSA provenance DSSE payload could not be decoded.';
          continue;
        }
        if (
          typeof decodedStatement !== 'object' ||
          decodedStatement === null ||
          Array.isArray(decodedStatement)
        ) {
          lastFailureDetail = 'SLSA provenance DSSE payload is not a valid in-toto statement.';
          continue;
        }
        validLineCount += 1;
        const subjectDigests = extractSubjectDigests(
          (decodedStatement as Record<string, unknown>)['subject']
        );
        for (const expected of expectedList) {
          if (subjectDigests.includes(expected)) {
            matchedDigests.add(expected);
          }
        }
        if (expectedList.length > 0 && matchedDigests.size < expectedList.length) {
          lastFailureDetail =
            'SLSA provenance DSSE attestation subject digest does not match Worker module SHA-256.';
        }
        continue;
      }

      validLineCount += 1;
      if (Array.isArray(record['subject'])) {
        const subjectDigests = extractSubjectDigests(record['subject']);
        for (const expected of expectedList) {
          if (subjectDigests.includes(expected)) {
            matchedDigests.add(expected);
          }
        }
        if (
          expectedList.length > 0 &&
          subjectDigests.length > 0 &&
          matchedDigests.size < expectedList.length
        ) {
          lastFailureDetail =
            'SLSA provenance attestation subject digest does not match Worker module SHA-256.';
        } else if (subjectDigests.length === 0) {
          hasUnconstrainedLegacyLine = true;
        }
      } else {
        hasUnconstrainedLegacyLine = true;
      }
    }

    if (expectedList.length === 0) {
      if (validLineCount > 0) {
        return { ok: true, detail: 'SLSA provenance bundle verified.' };
      }
      return {
        ok: false,
        detail: lastFailureDetail ?? 'SLSA provenance bundle contains no valid attestation.',
      };
    }

    if (matchedDigests.size === expectedList.length) {
      return { ok: true, detail: 'SLSA provenance bundle verified.' };
    }

    if (expectedList.length === 1 && hasUnconstrainedLegacyLine) {
      return { ok: true, detail: 'SLSA provenance bundle verified.' };
    }

    return {
      ok: false,
      detail: lastFailureDetail ?? 'SLSA provenance bundle contains no matching attestation.',
    };
  }

  private async uploadSpaAssetsBundle(params: {
    readonly releaseWithUrls: SiteUpdateReleaseInfo;
    readonly spaAssetsUrl: string;
  }): Promise<
    { readonly ok: true; readonly completionJwt: string } | { readonly ok: false; readonly detail: string }
  > {
    const { releaseWithUrls, spaAssetsUrl } = params;
    if (!releaseWithUrls.spa_assets_sha256) {
      return {
        ok: false,
        detail: `Release v${releaseWithUrls.version} is missing a required SPA assets SHA-256 checksum.`,
      };
    }

    const fetchFn = this.fetchImpl;
    const spaRes = await fetchFn(spaAssetsUrl, {
      headers: { 'user-agent': 'kinloom-site-updater' },
    });
    if (!spaRes.ok) {
      return {
        ok: false,
        detail: `Failed to download SPA assets bundle for v${releaseWithUrls.version} (HTTP ${spaRes.status}).`,
      };
    }
    if (spaRes.url && !isAllowedReleaseUrl(spaRes.url, this.allowedReleaseOrigins)) {
      return {
        ok: false,
        detail: `Untrusted redirected SPA assets URL: ${spaRes.url}`,
      };
    }

    const spaRawBytes = new Uint8Array(await spaRes.arrayBuffer());
    const actualSpaSha256 = await computeSha256Hex(spaRawBytes);
    const spaSafety = verifyReleaseSafety({
      currentVersion: this.currentVersion,
      release: releaseWithUrls,
      nowIso: this.clock.now().toISOString(),
      allowedOrigins: this.allowedReleaseOrigins,
      expectedSpaAssetsSha256: actualSpaSha256,
    });
    if (!spaSafety.ok) {
      return { ok: false, detail: spaSafety.reasons.join(' ') };
    }

    let parsedManifest: Partial<ReleaseSpaAssetsManifest>;
    try {
      parsedManifest = JSON.parse(new TextDecoder().decode(spaRawBytes)) as Partial<ReleaseSpaAssetsManifest>;
    } catch {
      return { ok: false, detail: 'SPA assets bundle contains malformed JSON.' };
    }

    const files = Array.isArray(parsedManifest.files) ? parsedManifest.files : [];
    if (files.length === 0) {
      return { ok: false, detail: 'SPA assets bundle contains zero files.' };
    }

    const manifestRecord: Record<string, { readonly hash: string; readonly size: number }> = {};
    const filesByHash = new Map<string, ReleaseSpaAssetEntry>();

    for (const file of files) {
      if (
        typeof file?.path !== 'string' ||
        !file.path.startsWith('/') ||
        typeof file.hash !== 'string' ||
        !/^[a-f0-9]{32}$/.test(file.hash) ||
        typeof file.content_base64 !== 'string' ||
        typeof file.size !== 'number' ||
        file.size < 0
      ) {
        return {
          ok: false,
          detail: `SPA assets bundle contains an invalid file entry ("${String(file?.path ?? '')}").`,
        };
      }
      const expectedHash = await computeCloudflareAssetHash(file.content_base64, file.path);
      if (expectedHash !== file.hash) {
        return {
          ok: false,
          detail: `Cloudflare 32-hex asset hash mismatch for SPA file "${file.path}".`,
        };
      }
      manifestRecord[file.path] = { hash: file.hash, size: file.size };
      filesByHash.set(file.hash, file);
    }

    const sessionRes = await fetchFn(this.scriptApiUrl('/assets-upload-session'), {
      method: 'POST',
      headers: this.authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ manifest: manifestRecord }),
    });

    let sessionEnvelope: CloudflareApiEnvelope<CloudflareAssetsUploadSessionResult> | null = null;
    try {
      sessionEnvelope =
        (await sessionRes.json()) as CloudflareApiEnvelope<CloudflareAssetsUploadSessionResult>;
    } catch {
      sessionEnvelope = null;
    }

    const sessionJwt = cleanOptionalString(sessionEnvelope?.result?.jwt);
    if (!sessionRes.ok || !sessionEnvelope?.success || !sessionJwt) {
      return {
        ok: false,
        detail: formatCloudflareError('assets upload session', sessionRes.status, sessionEnvelope),
      };
    }

    const buckets = Array.isArray(sessionEnvelope.result?.buckets) ? sessionEnvelope.result.buckets : [];
    if (buckets.length === 0) {
      return { ok: true, completionJwt: sessionJwt };
    }

    let completionJwt: string | null = null;
    for (const bucket of buckets) {
      if (!Array.isArray(bucket) || bucket.length === 0) {
        continue;
      }
      const bucketForm = new FormData();
      for (const hash of bucket) {
        const asset = filesByHash.get(hash);
        if (!asset) {
          return {
            ok: false,
            detail: `Cloudflare assets upload session requested unknown file hash "${hash}".`,
          };
        }
        const filePart = new File([asset.content_base64], hash, {
          type: asset.content_type || 'application/octet-stream',
        });
        bucketForm.append(hash, filePart);
      }

      const bucketRes = await fetchFn(this.accountApiUrl('/workers/assets/upload?base64=true'), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${sessionJwt}`,
        },
        body: bucketForm,
      });

      let bucketEnvelope: CloudflareApiEnvelope<CloudflareAssetsBucketUploadResult> | null = null;
      try {
        bucketEnvelope =
          (await bucketRes.json()) as CloudflareApiEnvelope<CloudflareAssetsBucketUploadResult>;
      } catch {
        bucketEnvelope = null;
      }

      if (!bucketRes.ok || !bucketEnvelope?.success) {
        return {
          ok: false,
          detail: formatCloudflareError('assets bucket upload', bucketRes.status, bucketEnvelope),
        };
      }

      const returnedJwt = cleanOptionalString(bucketEnvelope.result?.jwt);
      if (returnedJwt) {
        completionJwt = returnedJwt;
      }
    }

    if (!completionJwt) {
      return {
        ok: false,
        detail: 'Cloudflare assets bucket upload completed without returning a completion JWT.',
      };
    }

    return { ok: true, completionJwt };
  }

  private async promoteVersion(
    versionId: string,
    message: string
  ): Promise<{ readonly ok: boolean; readonly deploymentId?: string; readonly detail: string }> {
    const fetchFn = this.fetchImpl;
    const res = await fetchFn(this.scriptApiUrl('/deployments'), {
      method: 'POST',
      headers: this.authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        strategy: 'percentage',
        versions: [{ version_id: versionId, percentage: 100 }],
        annotations: { 'workers/message': message },
      }),
    });

    let envelope: CloudflareApiEnvelope<{ readonly id?: string }> | null = null;
    try {
      envelope = (await res.json()) as CloudflareApiEnvelope<{ readonly id?: string }>;
    } catch {
      envelope = null;
    }

    if (!res.ok || !envelope?.success) {
      return {
        ok: false,
        detail: formatCloudflareError('deployment promotion', res.status, envelope),
      };
    }

    const deploymentId = envelope.result?.id ?? versionId;
    return {
      ok: true,
      deploymentId,
      detail: `Promoted Worker version ${versionId} (deployment ${deploymentId}).`,
    };
  }

  async applyRelease(params: {
    readonly release: SiteUpdateReleaseInfo;
    readonly checkpoint: SiteUpdateCheckpoint | null;
  }): Promise<{ readonly ok: boolean; readonly detail: string }> {
    const { release } = params;

    if (this.customServerPluginIds.length > 0 && !this.allowCustomPluginOverwrite) {
      return {
        ok: false,
        detail: `Refusing generic Worker bundle upload because custom non-builtin server plugin(s) (${this.customServerPluginIds.join(', ')}) are registered. Configure siteUpdateDeployHook (or KINLOOM_DEPLOY_HOOK_URL) to trigger a repository build instead.`,
      };
    }

    let requiresDynamicOg =
      Boolean(this.siteConfig?.brand?.dynamicOg) ||
      Boolean(this.persistedWorkerOptions?.hasOgImageRasterizer);
    if (!requiresDynamicOg) {
      const persisted = await loadSiteRuntimeConfig(this.db);
      if (persisted?.workerOptions.hasOgImageRasterizer || persisted?.siteConfig.brand?.dynamicOg) {
        requiresDynamicOg = true;
      }
    }

    if (!release.provenance_url) {
      return {
        ok: false,
        detail: `Release v${release.version} is missing a required SLSA provenance attestation URL.`,
      };
    }

    if (requiresDynamicOg) {
      if (!release.dynamic_og_sha256 || !release.dynamic_og_wasm_sha256) {
        return {
          ok: false,
          detail: `Refusing self-update to v${release.version}: this archive requires the dynamic-og Worker variant (brand.dynamicOg or ogImageRasterizer is enabled), but release ${release.tag} is missing dynamic-og manifest metadata (script and WASM SHA-256 digests). Refusing to fall back to the standard bundle.`,
        };
      }
    } else if (!release.sha256) {
      return {
        ok: false,
        detail: `Release v${release.version} is missing a required SHA-256 checksum.`,
      };
    }

    const wasmModuleName = cleanOptionalString(release.dynamic_og_wasm_module_name) ?? 'resvg.wasm';
    if (requiresDynamicOg && !/^[A-Za-z0-9._-]+\.wasm$/.test(wasmModuleName)) {
      return {
        ok: false,
        detail: `Release v${release.version} specifies an invalid dynamic-og WASM module name "${wasmModuleName}".`,
      };
    }

    const standardBundleUrl =
      release.bundle_url ??
      `https://github.com/${this.releaseRepo}/releases/download/${release.tag}/kinloom-worker-${release.tag}.mjs`;
    const dynamicOgBundleUrl =
      release.dynamic_og_bundle_url ??
      `https://github.com/${this.releaseRepo}/releases/download/${release.tag}/kinloom-worker-dynamic-og-${release.tag}.mjs`;
    const dynamicOgWasmUrl =
      release.dynamic_og_wasm_url ??
      `https://github.com/${this.releaseRepo}/releases/download/${release.tag}/kinloom-resvg-${release.tag}.wasm`;

    const hasSpaAssets = Boolean(release.spa_assets_url || release.spa_assets_sha256);
    const spaAssetsUrl = hasSpaAssets
      ? (release.spa_assets_url ??
        `https://github.com/${this.releaseRepo}/releases/download/${release.tag}/kinloom-spa-assets-${release.tag}.json`)
      : null;

    const releaseWithUrls: SiteUpdateReleaseInfo = {
      ...release,
      ...(requiresDynamicOg
        ? {
            dynamic_og_bundle_url: dynamicOgBundleUrl,
            dynamic_og_wasm_url: dynamicOgWasmUrl,
          }
        : {
            bundle_url: standardBundleUrl,
          }),
      ...(spaAssetsUrl ? { spa_assets_url: spaAssetsUrl } : {}),
    };

    const preSafety = verifyReleaseSafety({
      currentVersion: this.currentVersion,
      release: releaseWithUrls,
      nowIso: this.clock.now().toISOString(),
      allowedOrigins: this.allowedReleaseOrigins,
    });
    if (!preSafety.ok) {
      return { ok: false, detail: preSafety.reasons.join(' ') };
    }

    const expectedProvenanceDigests = requiresDynamicOg
      ? [release.dynamic_og_sha256 as string, release.dynamic_og_wasm_sha256 as string]
      : [release.sha256 as string];
    const provenanceCheck = await this.verifyProvenanceAttestation(
      release.provenance_url,
      expectedProvenanceDigests
    );
    if (!provenanceCheck.ok) {
      return provenanceCheck;
    }

    const fetchFn = this.fetchImpl;
    const scriptUrl = requiresDynamicOg ? dynamicOgBundleUrl : standardBundleUrl;
    const bundleRes = await fetchFn(scriptUrl, {
      headers: { 'user-agent': 'kinloom-site-updater' },
    });
    if (!bundleRes.ok) {
      return {
        ok: false,
        detail: `Failed to download Worker release bundle for v${release.version} (HTTP ${bundleRes.status}).`,
      };
    }
    if (bundleRes.url && !isAllowedReleaseUrl(bundleRes.url, this.allowedReleaseOrigins)) {
      return {
        ok: false,
        detail: `Untrusted redirected Worker bundle URL: ${bundleRes.url}`,
      };
    }

    const bundleBytes = new Uint8Array(await bundleRes.arrayBuffer());
    const actualScriptSha256 = await computeSha256Hex(bundleBytes);

    let wasmBytes: Uint8Array<ArrayBuffer> | null = null;
    let actualWasmSha256: string | null = null;
    if (requiresDynamicOg) {
      const wasmRes = await fetchFn(dynamicOgWasmUrl, {
        headers: { 'user-agent': 'kinloom-site-updater' },
      });
      if (!wasmRes.ok) {
        return {
          ok: false,
          detail: `Failed to download dynamic-OG WASM module for v${release.version} (HTTP ${wasmRes.status}).`,
        };
      }
      if (wasmRes.url && !isAllowedReleaseUrl(wasmRes.url, this.allowedReleaseOrigins)) {
        return {
          ok: false,
          detail: `Untrusted redirected dynamic-OG WASM URL: ${wasmRes.url}`,
        };
      }
      wasmBytes = new Uint8Array(await wasmRes.arrayBuffer());
      actualWasmSha256 = await computeSha256Hex(wasmBytes);
    }

    const digestSafety = verifyReleaseSafety({
      currentVersion: this.currentVersion,
      release: releaseWithUrls,
      nowIso: this.clock.now().toISOString(),
      allowedOrigins: this.allowedReleaseOrigins,
      ...(requiresDynamicOg
        ? {
            expectedDynamicOgSha256: actualScriptSha256,
            expectedDynamicOgWasmSha256: actualWasmSha256,
          }
        : {
            expectedSha256: actualScriptSha256,
          }),
    });
    if (!digestSafety.ok) {
      return { ok: false, detail: digestSafety.reasons.join(' ') };
    }

    // Heal 0.95.x-0.97.x checkpoint column & persist runtime siteConfig before uploading new Worker version
    await ensureSiteUpdateCheckpointsWorkerVersionColumn(this.db);
    if (this.siteConfig) {
      const effectiveWorkerOptions: PersistedWorkerRuntimeOptions | undefined = requiresDynamicOg
        ? { ...this.persistedWorkerOptions, hasOgImageRasterizer: true }
        : this.persistedWorkerOptions;
      await persistSiteRuntimeConfig(
        this.db,
        {
          siteConfig: this.siteConfig,
          ...(effectiveWorkerOptions ? { workerOptions: effectiveWorkerOptions } : {}),
          updatedAt: this.clock.now().toISOString(),
        },
        { createTableIfMissing: true }
      );
    }

    let completionJwt: string | null = null;
    if (spaAssetsUrl) {
      const uploadedSpa = await this.uploadSpaAssetsBundle({ releaseWithUrls, spaAssetsUrl });
      if (!uploadedSpa.ok) {
        return uploadedSpa;
      }
      completionJwt = uploadedSpa.completionJwt;
    }

    const versionMetadata = completionJwt
      ? {
          main_module: 'kinloom-worker.mjs',
          compatibility_date: this.compatibilityDate,
          keep_bindings: [...NON_ASSET_KEEP_BINDING_TYPES],
          bindings: [{ type: 'assets', name: 'ASSETS' }],
          assets: {
            jwt: completionJwt,
            config: {
              run_worker_first: true,
              not_found_handling: 'single-page-application',
            },
          },
          annotations: {
            'workers/message': `Kinloom self-update to v${release.version}`,
            'workers/tag': release.tag,
          },
        }
      : {
          main_module: 'kinloom-worker.mjs',
          compatibility_date: this.compatibilityDate,
          keep_assets: true,
          keep_bindings: [...LEGACY_KEEP_BINDING_TYPES],
          annotations: {
            'workers/message': `Kinloom self-update to v${release.version}`,
            'workers/tag': release.tag,
          },
        };

    const form = new FormData();
    form.append(
      'metadata',
      new Blob([JSON.stringify(versionMetadata)], { type: 'application/json' }),
      'metadata.json'
    );
    form.append(
      'kinloom-worker.mjs',
      new Blob([bundleBytes], { type: 'application/javascript+module' }),
      'kinloom-worker.mjs'
    );
    if (wasmBytes) {
      form.append(wasmModuleName, new Blob([wasmBytes], { type: 'application/wasm' }), wasmModuleName);
    }

    const uploadRes = await fetchFn(this.scriptApiUrl('/versions'), {
      method: 'POST',
      headers: this.authHeaders(),
      body: form,
    });

    let uploadEnvelope: CloudflareApiEnvelope<{ readonly id?: string }> | null = null;
    try {
      uploadEnvelope = (await uploadRes.json()) as CloudflareApiEnvelope<{ readonly id?: string }>;
    } catch {
      uploadEnvelope = null;
    }

    const newVersionId = cleanOptionalString(uploadEnvelope?.result?.id);
    if (!uploadRes.ok || !uploadEnvelope?.success || !newVersionId) {
      return {
        ok: false,
        detail: formatCloudflareError('version upload', uploadRes.status, uploadEnvelope),
      };
    }

    const promoted = await this.promoteVersion(
      newVersionId,
      `Promote Kinloom v${release.version} (${release.tag})`
    );
    if (!promoted.ok) {
      return promoted;
    }

    return {
      ok: true,
      detail: `Uploaded Worker version ${newVersionId}${requiresDynamicOg ? ' (dynamic-og)' : ''}${completionJwt ? ' with SPA assets' : ''} and promoted Kinloom v${release.version} (${promoted.deploymentId}).`,
    };
  }

  async verifyPostUpdateHealth(
    targetVersion: string
  ): Promise<{ readonly ok: boolean; readonly detail: string }> {
    return probeHealthEndpoint(this.fetchImpl, this.healthCheckOrigin, targetVersion);
  }

  private async resolveCheckpointWorkerVersionId(checkpoint: SiteUpdateCheckpoint): Promise<string | null> {
    const direct = cleanOptionalString(checkpoint.worker_version_id);
    if (direct) {
      return direct;
    }
    const r2Key = checkpoint.backup_ref.replace(/^r2:\/\//, '');
    if (!r2Key) {
      return null;
    }
    try {
      const obj = await this.bucket.get(r2Key);
      if (!obj) {
        return null;
      }
      const parsed = JSON.parse(await obj.text()) as { worker_version_id?: string | null };
      return cleanOptionalString(parsed.worker_version_id);
    } catch {
      return null;
    }
  }

  async rollbackToCheckpoint(params: {
    readonly checkpoint: SiteUpdateCheckpoint;
    readonly restoreDataSnapshot: boolean;
  }): Promise<{ readonly ok: boolean; readonly detail: string }> {
    const { checkpoint } = params;
    const workerVersionId = await this.resolveCheckpointWorkerVersionId(checkpoint);
    if (!workerVersionId) {
      return {
        ok: false,
        detail: `Checkpoint ${checkpoint.checkpoint_id} has no recorded Cloudflare Worker Version ID to redeploy.`,
      };
    }

    const promoted = await this.promoteVersion(
      workerVersionId,
      `Rollback Kinloom to v${checkpoint.from_version} (checkpoint ${checkpoint.checkpoint_id})`
    );
    if (!promoted.ok) {
      return promoted;
    }

    return {
      ok: true,
      detail: `Redeployed Cloudflare Worker version ${workerVersionId} (v${checkpoint.from_version}) from checkpoint ${checkpoint.checkpoint_id}.`,
    };
  }
}
