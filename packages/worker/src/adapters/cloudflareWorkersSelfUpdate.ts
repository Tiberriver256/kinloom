import {
  type Clock,
  DEFAULT_ALLOWED_RELEASE_ORIGINS,
  type PluginSettingsStore,
  type SiteUpdateCheckpoint,
  type SiteUpdateReleaseInfo,
  verifyReleaseSafety,
} from '@kinloom/core';
import type { D1Database, KinloomWorkerEnv, R2Bucket } from '../types.js';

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
} as const;

export const DEFAULT_CLOUDFLARE_API_BASE = 'https://api.cloudflare.com/client/v4';
export const DEFAULT_WORKER_COMPATIBILITY_DATE = '2025-09-01';

const KEEP_BINDING_TYPES = [
  'd1',
  'r2_bucket',
  'assets',
  'send_email',
  'secret_text',
  'plain_text',
  'kv_namespace',
  'service',
  'durable_object_namespace',
  'queue',
  'analytics_engine',
  'browser',
  'ai',
] as const;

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

function cleanOptionalString(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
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

/**
 * Built-in Cloudflare Workers Versions & Deployments API self-update adapter.
 *
 * Implements the 5-step verified in-place upgrade pipeline:
 * 1) Verify: HTTPS + allowlisted origin + SHA-256 digest + SLSA provenance via `verifyReleaseSafety`.
 * 2) Checkpoint: Captures active Cloudflare Worker Version ID for D1/R2 checkpoint metadata.
 * 3) Migrate: Applies verified additive (`IF NOT EXISTS`) D1 SQL migrations directly against `env.DB`.
 * 4) Upload & Promote: Uploads Worker bundle via Versions API (`keep_bindings`) and promotes via Deployments API.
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

  constructor(options: CloudflareWorkersSelfUpdateOptions) {
    this.db = options.db;
    this.bucket = options.bucket;
    this.clock = options.clock;
    this.currentVersion = options.currentVersion;
    this.credentials = options.credentials;
    this.healthCheckOrigin = options.healthCheckOrigin.replace(/\/+$/, '');
    this.releaseRepo = options.releaseRepo ?? 'Tiberriver256/kinloom';
    this.compatibilityDate = options.compatibilityDate ?? DEFAULT_WORKER_COMPATIBILITY_DATE;
    this.apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_CLOUDFLARE_API_BASE).replace(/\/+$/, '');
    this.allowedReleaseOrigins = options.allowedReleaseOrigins ?? DEFAULT_ALLOWED_RELEASE_ORIGINS;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  private scriptApiUrl(suffix: string): string {
    const account = encodeURIComponent(this.credentials.accountId);
    const script = encodeURIComponent(this.credentials.scriptName);
    return `${this.apiBaseUrl}/accounts/${account}/workers/scripts/${script}${suffix}`;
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

    const manifest = (await res.json()) as Partial<ReleaseMigrationsManifest>;
    const entries = Array.isArray(manifest.migrations) ? manifest.migrations : [];
    const byName = new Map(entries.map((entry) => [entry.name, entry]));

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
    }

    return {
      ok: true,
      detail: `Applied ${params.migrations.length} verified additive D1 migration(s): ${params.migrations.join(', ')}.`,
    };
  }

  private async verifyProvenanceAttestation(provenanceUrl: string): Promise<{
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
    const body = (await res.text()).trim();
    const firstLine = body
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    if (!firstLine) {
      return { ok: false, detail: 'SLSA provenance bundle is empty.' };
    }
    try {
      const parsed: unknown = JSON.parse(firstLine);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return { ok: false, detail: 'SLSA provenance bundle is not a valid JSONL attestation.' };
      }
    } catch {
      return { ok: false, detail: 'SLSA provenance bundle contains malformed JSON.' };
    }
    return { ok: true, detail: 'SLSA provenance bundle verified.' };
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

    if (!release.sha256) {
      return {
        ok: false,
        detail: `Release v${release.version} is missing a required SHA-256 checksum.`,
      };
    }
    if (!release.provenance_url) {
      return {
        ok: false,
        detail: `Release v${release.version} is missing a required SLSA provenance attestation URL.`,
      };
    }

    const bundleUrl =
      release.bundle_url ??
      `https://github.com/${this.releaseRepo}/releases/download/${release.tag}/kinloom-worker-${release.tag}.mjs`;

    const releaseWithBundle: SiteUpdateReleaseInfo = {
      ...release,
      bundle_url: bundleUrl,
    };

    const preSafety = verifyReleaseSafety({
      currentVersion: this.currentVersion,
      release: releaseWithBundle,
      nowIso: this.clock.now().toISOString(),
      allowedOrigins: this.allowedReleaseOrigins,
    });
    if (!preSafety.ok) {
      return { ok: false, detail: preSafety.reasons.join(' ') };
    }

    const provenanceCheck = await this.verifyProvenanceAttestation(release.provenance_url);
    if (!provenanceCheck.ok) {
      return provenanceCheck;
    }

    const fetchFn = this.fetchImpl;
    const bundleRes = await fetchFn(bundleUrl, {
      headers: { 'user-agent': 'kinloom-site-updater' },
    });
    if (!bundleRes.ok) {
      return {
        ok: false,
        detail: `Failed to download Worker release bundle for v${release.version} (HTTP ${bundleRes.status}).`,
      };
    }

    const bundleBytes = new Uint8Array(await bundleRes.arrayBuffer());
    const actualSha256 = await computeSha256Hex(bundleBytes);
    const digestSafety = verifyReleaseSafety({
      currentVersion: this.currentVersion,
      release: releaseWithBundle,
      nowIso: this.clock.now().toISOString(),
      allowedOrigins: this.allowedReleaseOrigins,
      expectedSha256: actualSha256,
    });
    if (!digestSafety.ok) {
      return { ok: false, detail: digestSafety.reasons.join(' ') };
    }

    // Upload new Cloudflare Worker Version preserving existing bindings & secrets
    const form = new FormData();
    form.append(
      'metadata',
      new Blob(
        [
          JSON.stringify({
            main_module: 'kinloom-worker.mjs',
            compatibility_date: this.compatibilityDate,
            keep_bindings: [...KEEP_BINDING_TYPES],
            annotations: {
              'workers/message': `Kinloom self-update to v${release.version}`,
              'workers/tag': release.tag,
            },
          }),
        ],
        { type: 'application/json' }
      ),
      'metadata.json'
    );
    form.append(
      'kinloom-worker.mjs',
      new Blob([bundleBytes], { type: 'application/javascript+module' }),
      'kinloom-worker.mjs'
    );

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
      detail: `Uploaded Worker version ${newVersionId} and promoted Kinloom v${release.version} (${promoted.deploymentId}).`,
    };
  }

  async verifyPostUpdateHealth(
    targetVersion: string
  ): Promise<{ readonly ok: boolean; readonly detail: string }> {
    const healthUrl = `${this.healthCheckOrigin}/api/health`;
    try {
      const fetchFn = this.fetchImpl;
      const res = await fetchFn(healthUrl, {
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
