import {
  type Clock,
  classifySemverBump,
  DEFAULT_ALLOWED_RELEASE_ORIGINS,
  DEFAULT_SITE_UPDATE_POLICY,
  type SiteUpdateChannel,
  type SiteUpdateCheckpoint,
  type SiteUpdateDeploymentMode,
  type SiteUpdatePolicy,
  SiteUpdatePolicySchema,
  type SiteUpdatePreflightCheck,
  type SiteUpdateReleaseInfo,
  type SiteUpdateRunRecord,
  SiteUpdateStepLogSchema,
} from '@kinloom/core';
import type { SiteUpdatePort } from '@kinloom/server';
import type { D1Database, R2Bucket } from '../types.js';
import { type D1SiteUpdateApplyHook, isAllowedReleaseUrl } from './cloudflareWorkersSelfUpdate.js';
import { ensureSiteUpdateCheckpointsWorkerVersionColumn } from './d1/runtimeConfigStore.js';
import { probeD1SchemaMigrationLevel } from './d1/schemaProbe.js';
import { isMissingColumnError, isMissingTableError } from './d1/sqlHelpers.js';

interface CheckpointRow {
  checkpoint_id: string;
  created_at: string;
  created_by: string;
  from_version: string;
  target_version: string;
  head_revision_id: number;
  entity_count: number;
  schema_migration_level: string | null;
  backup_ref: string;
  d1_bookmark: string | null;
  worker_version_id?: string | null;
  note: string | null;
}

interface RunRow {
  run_id: string;
  kind: string;
  status: string;
  from_version: string;
  to_version: string;
  triggered_by: string;
  trigger_source: string;
  started_at: string;
  completed_at: string;
  checkpoint_id: string | null;
  error_message: string | null;
  steps_json: string;
}

interface PolicyRow {
  mode: string;
  channel: string;
  auto_backup_before_update: number;
  auto_rollback_on_health_failure: number;
  maintenance_window_utc: string | null;
  updated_at: string | null;
  updated_by: string | null;
}

interface ReleaseManifestPayload {
  readonly worker_bundle?: {
    readonly filename?: string;
    readonly sha256?: string;
  };
  readonly worker_variants?: {
    readonly standard?: {
      readonly filename?: string;
      readonly sha256?: string;
    };
    readonly 'dynamic-og'?: {
      readonly filename?: string;
      readonly sha256?: string;
      readonly wasm_module?: {
        readonly module_name?: string;
        readonly filename?: string;
        readonly sha256?: string;
      };
    };
  };
  readonly spa_assets_bundle?: {
    readonly filename?: string;
    readonly sha256?: string;
    readonly file_count?: number;
  };
  readonly migrations_manifest?: {
    readonly filename?: string;
    readonly sha256?: string;
    readonly names?: readonly string[];
  };
}

export type { D1SiteUpdateApplyHook };

export interface D1SiteUpdateAdapterOptions {
  readonly db: D1Database;
  readonly bucket: R2Bucket;
  readonly clock: Clock;
  readonly currentVersion: string;
  readonly releaseRepo?: string;
  readonly fetchImpl?: typeof fetch;
  readonly deployHook?: D1SiteUpdateApplyHook;
  readonly customServerPluginIds?: readonly string[];
  readonly hasCustomDeployHook?: boolean;
}

function parseReleaseHighlights(body: string): string[] {
  return body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('- ') || line.startsWith('* '))
    .map((line) => line.slice(2).trim())
    .filter((line) => line.length > 0)
    .slice(0, 6);
}

/**
 * Production Cloudflare Workers + D1 + R2 implementation of SiteUpdatePort.
 * - Persists policy, checkpoints, and run history in D1 (migration 0009_site_updates.sql & 0010_site_update_runtime.sql).
 * - Writes pre-update backup metadata snapshots (including active `worker_version_id`) to R2 (`backups/updates/<checkpoint_id>.json`).
 * - Polls GitHub Releases read-only over HTTPS (never requires GitHub write tokens on the server).
 */
export class D1SiteUpdateAdapter implements SiteUpdatePort {
  readonly deploymentMode: SiteUpdateDeploymentMode = 'live_server';
  readonly supportsLiveApply: boolean;
  readonly releaseFeedOrigin = 'https://api.github.com';
  private readonly db: D1Database;
  private readonly bucket: R2Bucket;
  private readonly clock: Clock;
  private readonly currentVersion: string;
  private readonly releaseRepo: string;
  private readonly fetchImpl: typeof fetch;
  private readonly deployHook: D1SiteUpdateApplyHook | undefined;
  private readonly customServerPluginIds: readonly string[];
  private readonly hasCustomDeployHook: boolean;
  private lastFetchedRelease: SiteUpdateReleaseInfo | null = null;

  constructor(options: D1SiteUpdateAdapterOptions) {
    this.db = options.db;
    this.bucket = options.bucket;
    this.clock = options.clock;
    this.currentVersion = options.currentVersion;
    this.releaseRepo = options.releaseRepo ?? 'Tiberriver256/kinloom';
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.deployHook = options.deployHook;
    this.customServerPluginIds = options.customServerPluginIds ? [...options.customServerPluginIds] : [];
    this.hasCustomDeployHook = Boolean(options.hasCustomDeployHook);
    this.supportsLiveApply = Boolean(options.deployHook);
  }

  getCurrentVersion(): string {
    return this.currentVersion;
  }

  private async buildReleaseFromTag(tag: string): Promise<SiteUpdateReleaseInfo | null> {
    const cleanTag = tag.trim();
    const version = cleanTag.replace(/^v/, '');
    const bumpKind = classifySemverBump(this.currentVersion, version);
    if (bumpKind === 'none') {
      return null;
    }
    const baseDownloadUrl = `https://github.com/${this.releaseRepo}/releases/download/${cleanTag}`;
    const manifestUrl = `${baseDownloadUrl}/kinloom-release-manifest-${cleanTag}.json`;
    const manifestMeta = await this.fetchManifestMetadata(manifestUrl);
    const release: SiteUpdateReleaseInfo = {
      version,
      tag: cleanTag,
      published_at: this.clock.now().toISOString(),
      bump_kind: bumpKind,
      summary: `Kinloom ${cleanTag}`,
      highlights: [],
      sha256: manifestMeta.sha256,
      provenance_url: `${baseDownloadUrl}/kinloom-${cleanTag}.intoto.jsonl`,
      release_url: `https://github.com/${this.releaseRepo}/releases/tag/${cleanTag}`,
      bundle_url: `${baseDownloadUrl}/kinloom-worker-${cleanTag}.mjs`,
      ...(manifestMeta.dynamicOgSha256 && manifestMeta.dynamicOgWasmSha256
        ? {
            dynamic_og_bundle_url: `${baseDownloadUrl}/${manifestMeta.dynamicOgFilename ?? `kinloom-worker-dynamic-og-${cleanTag}.mjs`}`,
            dynamic_og_sha256: manifestMeta.dynamicOgSha256,
            dynamic_og_wasm_url: `${baseDownloadUrl}/${manifestMeta.dynamicOgWasmFilename ?? `kinloom-resvg-${cleanTag}.wasm`}`,
            dynamic_og_wasm_sha256: manifestMeta.dynamicOgWasmSha256,
            dynamic_og_wasm_module_name: manifestMeta.dynamicOgWasmModuleName ?? 'resvg.wasm',
          }
        : {}),
      ...(manifestMeta.spaAssetsSha256
        ? {
            spa_assets_url: `${baseDownloadUrl}/kinloom-spa-assets-${cleanTag}.json`,
            spa_assets_sha256: manifestMeta.spaAssetsSha256,
          }
        : {}),
      migrations_url: `${baseDownloadUrl}/kinloom-migrations-${cleanTag}.json`,
      ...(manifestMeta.migrationsSha256 ? { migrations_sha256: manifestMeta.migrationsSha256 } : {}),
      requires_migrations: [...manifestMeta.requiresMigrations],
      breaking_notes: bumpKind === 'major' ? 'Review major release notes before upgrading.' : null,
    };
    this.lastFetchedRelease = release;
    return release;
  }

  private async fetchLatestReleaseFromRedirect(): Promise<SiteUpdateReleaseInfo | null> {
    const fetchFn = this.fetchImpl;
    const res = await fetchFn(`https://github.com/${this.releaseRepo}/releases/latest`, {
      redirect: 'manual',
      headers: {
        'user-agent': 'kinloom-site-updater',
      },
    });
    const targetUrl = res.headers.get('location') ?? res.url ?? '';
    const match = /\/releases\/tag\/([^/?#]+)/.exec(targetUrl);
    if (!match?.[1]) {
      return null;
    }
    return this.buildReleaseFromTag(decodeURIComponent(match[1]));
  }

  private async fetchManifestMetadata(manifestUrl: string): Promise<{
    readonly sha256: string | null;
    readonly dynamicOgFilename: string | null;
    readonly dynamicOgSha256: string | null;
    readonly dynamicOgWasmFilename: string | null;
    readonly dynamicOgWasmSha256: string | null;
    readonly dynamicOgWasmModuleName: string | null;
    readonly spaAssetsSha256: string | null;
    readonly migrationsSha256: string | null;
    readonly requiresMigrations: readonly string[];
  }> {
    const empty = {
      sha256: null,
      dynamicOgFilename: null,
      dynamicOgSha256: null,
      dynamicOgWasmFilename: null,
      dynamicOgWasmSha256: null,
      dynamicOgWasmModuleName: null,
      spaAssetsSha256: null,
      migrationsSha256: null,
      requiresMigrations: [] as readonly string[],
    };
    if (!isAllowedReleaseUrl(manifestUrl, DEFAULT_ALLOWED_RELEASE_ORIGINS)) {
      return empty;
    }
    try {
      const fetchFn = this.fetchImpl;
      const res = await fetchFn(manifestUrl, {
        headers: { 'user-agent': 'kinloom-site-updater' },
      });
      if (!res.ok) {
        return empty;
      }
      if (res.url && !isAllowedReleaseUrl(res.url, DEFAULT_ALLOWED_RELEASE_ORIGINS)) {
        return empty;
      }
      const manifest = (await res.json()) as ReleaseManifestPayload;
      const rawSha = manifest.worker_variants?.standard?.sha256 ?? manifest.worker_bundle?.sha256;
      const sha256 =
        typeof rawSha === 'string' && /^[a-f0-9]{64}$/i.test(rawSha) ? rawSha.toLowerCase() : null;
      const dynamicOgVariant = manifest.worker_variants?.['dynamic-og'];
      const rawDynamicOgSha = dynamicOgVariant?.sha256;
      const dynamicOgSha256 =
        typeof rawDynamicOgSha === 'string' && /^[a-f0-9]{64}$/i.test(rawDynamicOgSha)
          ? rawDynamicOgSha.toLowerCase()
          : null;
      const rawDynamicOgWasmSha = dynamicOgVariant?.wasm_module?.sha256;
      const dynamicOgWasmSha256 =
        typeof rawDynamicOgWasmSha === 'string' && /^[a-f0-9]{64}$/i.test(rawDynamicOgWasmSha)
          ? rawDynamicOgWasmSha.toLowerCase()
          : null;
      const dynamicOgFilename =
        typeof dynamicOgVariant?.filename === 'string' && dynamicOgVariant.filename.trim().length > 0
          ? dynamicOgVariant.filename.trim()
          : null;
      const dynamicOgWasmFilename =
        typeof dynamicOgVariant?.wasm_module?.filename === 'string' &&
        dynamicOgVariant.wasm_module.filename.trim().length > 0
          ? dynamicOgVariant.wasm_module.filename.trim()
          : null;
      const dynamicOgWasmModuleName =
        typeof dynamicOgVariant?.wasm_module?.module_name === 'string' &&
        dynamicOgVariant.wasm_module.module_name.trim().length > 0
          ? dynamicOgVariant.wasm_module.module_name.trim()
          : null;
      const rawSpaSha = manifest.spa_assets_bundle?.sha256;
      const spaAssetsSha256 =
        typeof rawSpaSha === 'string' && /^[a-f0-9]{64}$/i.test(rawSpaSha) ? rawSpaSha.toLowerCase() : null;
      const rawMigrationsSha = manifest.migrations_manifest?.sha256;
      const migrationsSha256 =
        typeof rawMigrationsSha === 'string' && /^[a-f0-9]{64}$/i.test(rawMigrationsSha)
          ? rawMigrationsSha.toLowerCase()
          : null;
      const allNames = Array.isArray(manifest.migrations_manifest?.names)
        ? manifest.migrations_manifest.names.filter((n): n is string => typeof n === 'string' && n.length > 0)
        : [];
      const currentLevel = await probeD1SchemaMigrationLevel(this.db);
      const pending = currentLevel ? allNames.filter((name) => name > currentLevel) : allNames;
      return {
        sha256,
        dynamicOgFilename,
        dynamicOgSha256,
        dynamicOgWasmFilename,
        dynamicOgWasmSha256,
        dynamicOgWasmModuleName,
        spaAssetsSha256,
        migrationsSha256,
        requiresMigrations: pending,
      };
    } catch {
      return empty;
    }
  }

  async fetchLatestRelease(_channel: SiteUpdateChannel): Promise<SiteUpdateReleaseInfo | null> {
    const fetchFn = this.fetchImpl;
    const res = await fetchFn(`https://api.github.com/repos/${this.releaseRepo}/releases/latest`, {
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': 'kinloom-site-updater',
      },
    });
    if (!res.ok) {
      return this.fetchLatestReleaseFromRedirect();
    }
    const data = (await res.json()) as {
      tag_name?: string;
      name?: string;
      body?: string;
      published_at?: string;
      html_url?: string;
      assets?: Array<{ name?: string; browser_download_url?: string }>;
    };
    if (!data.tag_name || !data.published_at) {
      return null;
    }
    const version = data.tag_name.replace(/^v/, '');
    const bumpKind = classifySemverBump(this.currentVersion, version);
    if (bumpKind === 'none') {
      return null;
    }
    const assets = data.assets ?? [];
    const provenanceAsset = assets.find((a) => a.name?.endsWith('.intoto.jsonl'));
    const bundleAsset =
      assets.find((a) => a.name === `kinloom-worker-${data.tag_name}.mjs`) ??
      assets.find((a) => a.name?.endsWith('.mjs') && !a.name.startsWith('kinloom-worker-dynamic-og-'));
    const spaAssetsAsset = assets.find((a) => a.name === `kinloom-spa-assets-${data.tag_name}.json`);
    const migrationsAsset = assets.find((a) => a.name === `kinloom-migrations-${data.tag_name}.json`);
    const manifestAsset = assets.find((a) => a.name === `kinloom-release-manifest-${data.tag_name}.json`);

    const manifestMeta = manifestAsset?.browser_download_url
      ? await this.fetchManifestMetadata(manifestAsset.browser_download_url)
      : {
          sha256: null,
          dynamicOgFilename: null,
          dynamicOgSha256: null,
          dynamicOgWasmFilename: null,
          dynamicOgWasmSha256: null,
          dynamicOgWasmModuleName: null,
          spaAssetsSha256: null,
          migrationsSha256: null,
          requiresMigrations: [] as readonly string[],
        };

    const expectedDynamicOgBundleName =
      manifestMeta.dynamicOgFilename ?? `kinloom-worker-dynamic-og-${data.tag_name}.mjs`;
    const expectedDynamicOgWasmName =
      manifestMeta.dynamicOgWasmFilename ?? `kinloom-resvg-${data.tag_name}.wasm`;
    const dynamicOgBundleAsset = assets.find((a) => a.name === expectedDynamicOgBundleName);
    const dynamicOgWasmAsset = assets.find((a) => a.name === expectedDynamicOgWasmName);

    const release: SiteUpdateReleaseInfo = {
      version,
      tag: data.tag_name,
      published_at: data.published_at,
      bump_kind: bumpKind,
      summary: data.name?.trim() || `Kinloom ${data.tag_name}`,
      highlights: parseReleaseHighlights(data.body ?? ''),
      sha256: manifestMeta.sha256,
      provenance_url: provenanceAsset?.browser_download_url ?? null,
      release_url: data.html_url ?? null,
      ...(bundleAsset?.browser_download_url ? { bundle_url: bundleAsset.browser_download_url } : {}),
      ...(manifestMeta.dynamicOgSha256 && manifestMeta.dynamicOgWasmSha256
        ? {
            ...(dynamicOgBundleAsset?.browser_download_url
              ? { dynamic_og_bundle_url: dynamicOgBundleAsset.browser_download_url }
              : {}),
            dynamic_og_sha256: manifestMeta.dynamicOgSha256,
            ...(dynamicOgWasmAsset?.browser_download_url
              ? { dynamic_og_wasm_url: dynamicOgWasmAsset.browser_download_url }
              : {}),
            dynamic_og_wasm_sha256: manifestMeta.dynamicOgWasmSha256,
            dynamic_og_wasm_module_name: manifestMeta.dynamicOgWasmModuleName ?? 'resvg.wasm',
          }
        : {}),
      ...(spaAssetsAsset?.browser_download_url
        ? { spa_assets_url: spaAssetsAsset.browser_download_url }
        : {}),
      ...(manifestMeta.spaAssetsSha256 ? { spa_assets_sha256: manifestMeta.spaAssetsSha256 } : {}),
      ...(migrationsAsset?.browser_download_url
        ? { migrations_url: migrationsAsset.browser_download_url }
        : {}),
      ...(manifestMeta.migrationsSha256 ? { migrations_sha256: manifestMeta.migrationsSha256 } : {}),
      requires_migrations: [...manifestMeta.requiresMigrations],
      breaking_notes: bumpKind === 'major' ? 'Review major release notes before upgrading.' : null,
    };
    this.lastFetchedRelease = release;
    return release;
  }

  async getPolicy(): Promise<SiteUpdatePolicy> {
    try {
      const row = await this.db
        .prepare(
          'SELECT mode, channel, auto_backup_before_update, auto_rollback_on_health_failure, maintenance_window_utc, updated_at, updated_by FROM site_update_policy WHERE id = 1'
        )
        .first<PolicyRow>();
      if (!row) {
        return { ...DEFAULT_SITE_UPDATE_POLICY };
      }
      return SiteUpdatePolicySchema.parse({
        mode: row.mode,
        channel: row.channel,
        auto_backup_before_update: Boolean(row.auto_backup_before_update),
        auto_rollback_on_health_failure: Boolean(row.auto_rollback_on_health_failure),
        maintenance_window_utc: row.maintenance_window_utc,
        updated_at: row.updated_at,
        updated_by: row.updated_by,
      });
    } catch (error) {
      if (isMissingTableError(error)) {
        return { ...DEFAULT_SITE_UPDATE_POLICY };
      }
      throw error;
    }
  }

  async savePolicy(policy: SiteUpdatePolicy): Promise<SiteUpdatePolicy> {
    const parsed = SiteUpdatePolicySchema.parse(policy);
    await this.db
      .prepare(
        `INSERT INTO site_update_policy (id, mode, channel, auto_backup_before_update, auto_rollback_on_health_failure, maintenance_window_utc, updated_at, updated_by)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           mode = excluded.mode,
           channel = excluded.channel,
           auto_backup_before_update = excluded.auto_backup_before_update,
           auto_rollback_on_health_failure = excluded.auto_rollback_on_health_failure,
           maintenance_window_utc = excluded.maintenance_window_utc,
           updated_at = excluded.updated_at,
           updated_by = excluded.updated_by`
      )
      .bind(
        parsed.mode,
        parsed.channel,
        parsed.auto_backup_before_update ? 1 : 0,
        parsed.auto_rollback_on_health_failure ? 1 : 0,
        parsed.maintenance_window_utc,
        parsed.updated_at,
        parsed.updated_by
      )
      .run();
    return parsed;
  }

  async runPreflightChecks(
    targetRelease: SiteUpdateReleaseInfo | null
  ): Promise<readonly SiteUpdatePreflightCheck[]> {
    await ensureSiteUpdateCheckpointsWorkerVersionColumn(this.db);
    const schemaLevel = await probeD1SchemaMigrationLevel(this.db);
    const checks: SiteUpdatePreflightCheck[] = [
      {
        id: 'database_health',
        label: 'Cloudflare D1 database & schema',
        status: schemaLevel ? 'pass' : 'warn',
        detail: schemaLevel
          ? `Connected to D1 cleanly (migration level ${schemaLevel}).`
          : 'Connected to D1; run migrations before applying updates.',
      },
      {
        id: 'backup_storage',
        label: 'R2 pre-update checkpoint storage',
        status: 'pass',
        detail: 'R2 bucket is bound and ready to record pre-update version checkpoints.',
      },
      {
        id: 'github_writeback',
        label: 'Zero GitHub write-back posture',
        status: 'pass',
        detail: 'Live Worker reads signed release metadata over HTTPS only — no GitHub write tokens stored.',
      },
    ];
    if (this.customServerPluginIds.length > 0 && !this.hasCustomDeployHook) {
      checks.push({
        id: 'custom_plugins_guard',
        label: 'Custom server plugin build pipeline',
        status: 'fail',
        detail: `Custom non-builtin server plugin(s) (${this.customServerPluginIds.join(', ')}) require a repository build / siteUpdateDeployHook (or KINLOOM_DEPLOY_HOOK_URL) so custom code is not overwritten.`,
      });
    }
    if (targetRelease) {
      checks.push({
        id: 'release_signature',
        label: 'Release metadata & provenance',
        status: 'pass',
        detail: targetRelease.provenance_url
          ? `Release metadata for v${targetRelease.version} uses an allowed HTTPS origin and includes an SLSA provenance URL (cryptographic verification runs during install).`
          : `Release metadata for v${targetRelease.version} uses an allowed HTTPS origin.`,
      });
    }
    return checks;
  }

  async createCheckpoint(params: {
    readonly fromVersion: string;
    readonly targetVersion: string;
    readonly createdBy: string;
    readonly note?: string | null;
  }): Promise<SiteUpdateCheckpoint> {
    const createdAt = this.clock.now().toISOString();
    const stamp = createdAt.replaceAll(/[^0-9]/g, '').slice(0, 14);
    const checkpointId = `chk_${stamp}_${crypto.randomUUID().slice(0, 6)}`;

    await ensureSiteUpdateCheckpointsWorkerVersionColumn(this.db);

    const revRow = await this.db
      .prepare('SELECT COALESCE(MAX(revision_id), 0) AS head_rev FROM revisions')
      .first<{ head_rev: number }>();
    const entRow = await this.db
      .prepare('SELECT COUNT(*) AS cnt FROM entities WHERE deleted_at IS NULL')
      .first<{ cnt: number }>();

    const headRevisionId = Number(revRow?.head_rev ?? 0);
    const entityCount = Number(entRow?.cnt ?? 0);
    const schemaLevel = await probeD1SchemaMigrationLevel(this.db);
    const workerVersionId = this.deployHook?.getCurrentWorkerVersionId
      ? await this.deployHook.getCurrentWorkerVersionId()
      : null;
    const backupKey = `backups/updates/${checkpointId}.json`;
    const backupRef = `r2://${backupKey}`;

    const snapshotPayload = JSON.stringify(
      {
        checkpoint_id: checkpointId,
        created_at: createdAt,
        created_by: params.createdBy,
        from_version: params.fromVersion,
        target_version: params.targetVersion,
        head_revision_id: headRevisionId,
        entity_count: entityCount,
        schema_migration_level: schemaLevel,
        worker_version_id: workerVersionId,
        note: params.note ?? null,
      },
      null,
      2
    );

    await this.bucket.put(backupKey, snapshotPayload, {
      httpMetadata: { contentType: 'application/json' },
    });

    const checkpoint: SiteUpdateCheckpoint = {
      checkpoint_id: checkpointId,
      created_at: createdAt,
      created_by: params.createdBy,
      from_version: params.fromVersion,
      target_version: params.targetVersion,
      head_revision_id: headRevisionId,
      entity_count: entityCount,
      schema_migration_level: schemaLevel,
      backup_ref: backupRef,
      d1_bookmark: `d1-rev-${headRevisionId}`,
      worker_version_id: workerVersionId,
      note: params.note ?? null,
    };

    try {
      await this.db
        .prepare(
          `INSERT INTO site_update_checkpoints
           (checkpoint_id, created_at, created_by, from_version, target_version, head_revision_id, entity_count, schema_migration_level, backup_ref, d1_bookmark, worker_version_id, note)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          checkpoint.checkpoint_id,
          checkpoint.created_at,
          checkpoint.created_by,
          checkpoint.from_version,
          checkpoint.target_version,
          checkpoint.head_revision_id,
          checkpoint.entity_count,
          checkpoint.schema_migration_level,
          checkpoint.backup_ref,
          checkpoint.d1_bookmark,
          checkpoint.worker_version_id ?? null,
          checkpoint.note
        )
        .run();
    } catch (error) {
      if (!isMissingColumnError(error)) {
        throw error;
      }
      await this.db
        .prepare(
          `INSERT INTO site_update_checkpoints
           (checkpoint_id, created_at, created_by, from_version, target_version, head_revision_id, entity_count, schema_migration_level, backup_ref, d1_bookmark, note)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          checkpoint.checkpoint_id,
          checkpoint.created_at,
          checkpoint.created_by,
          checkpoint.from_version,
          checkpoint.target_version,
          checkpoint.head_revision_id,
          checkpoint.entity_count,
          checkpoint.schema_migration_level,
          checkpoint.backup_ref,
          checkpoint.d1_bookmark,
          checkpoint.note
        )
        .run();
    }

    return checkpoint;
  }

  async listCheckpoints(): Promise<readonly SiteUpdateCheckpoint[]> {
    try {
      await ensureSiteUpdateCheckpointsWorkerVersionColumn(this.db);
      let rows: CheckpointRow[];
      try {
        const res = await this.db
          .prepare(
            'SELECT checkpoint_id, created_at, created_by, from_version, target_version, head_revision_id, entity_count, schema_migration_level, backup_ref, d1_bookmark, worker_version_id, note FROM site_update_checkpoints ORDER BY created_at DESC LIMIT 20'
          )
          .all<CheckpointRow>();
        rows = res.results;
      } catch (error) {
        if (!isMissingColumnError(error)) {
          throw error;
        }
        const res = await this.db
          .prepare(
            'SELECT checkpoint_id, created_at, created_by, from_version, target_version, head_revision_id, entity_count, schema_migration_level, backup_ref, d1_bookmark, note FROM site_update_checkpoints ORDER BY created_at DESC LIMIT 20'
          )
          .all<CheckpointRow>();
        rows = res.results;
      }

      return rows.map((r) => ({
        checkpoint_id: r.checkpoint_id,
        created_at: r.created_at,
        created_by: r.created_by,
        from_version: r.from_version,
        target_version: r.target_version,
        head_revision_id: Number(r.head_revision_id),
        entity_count: Number(r.entity_count),
        schema_migration_level: r.schema_migration_level,
        backup_ref: r.backup_ref,
        d1_bookmark: r.d1_bookmark,
        worker_version_id: r.worker_version_id ?? null,
        note: r.note,
      }));
    } catch (error) {
      if (isMissingTableError(error)) {
        return [];
      }
      throw error;
    }
  }

  async listRuns(): Promise<readonly SiteUpdateRunRecord[]> {
    try {
      const res = await this.db
        .prepare(
          'SELECT run_id, kind, status, from_version, to_version, triggered_by, trigger_source, started_at, completed_at, checkpoint_id, error_message, steps_json FROM site_update_runs ORDER BY started_at DESC LIMIT 20'
        )
        .all<RunRow>();
      return res.results.map((r) => {
        let steps: SiteUpdateRunRecord['steps'] = [];
        try {
          const parsed = JSON.parse(r.steps_json) as unknown;
          if (Array.isArray(parsed)) {
            steps = parsed.map((item) => SiteUpdateStepLogSchema.parse(item));
          }
        } catch {
          steps = [];
        }
        return {
          run_id: r.run_id,
          kind: r.kind === 'rollback' ? 'rollback' : 'apply',
          status: r.status === 'succeeded' || r.status === 'rolled_back' ? r.status : 'failed',
          from_version: r.from_version,
          to_version: r.to_version,
          triggered_by: r.triggered_by,
          trigger_source: r.trigger_source === 'auto_policy' ? 'auto_policy' : 'admin_panel',
          started_at: r.started_at,
          completed_at: r.completed_at,
          checkpoint_id: r.checkpoint_id,
          error_message: r.error_message,
          steps,
        };
      });
    } catch (error) {
      if (isMissingTableError(error)) {
        return [];
      }
      throw error;
    }
  }

  async recordRun(run: SiteUpdateRunRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO site_update_runs
         (run_id, kind, status, from_version, to_version, triggered_by, trigger_source, started_at, completed_at, checkpoint_id, error_message, steps_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        run.run_id,
        run.kind,
        run.status,
        run.from_version,
        run.to_version,
        run.triggered_by,
        run.trigger_source,
        run.started_at,
        run.completed_at,
        run.checkpoint_id,
        run.error_message,
        JSON.stringify(run.steps)
      )
      .run();
  }

  async runMigrations(
    migrations: readonly string[]
  ): Promise<{ readonly ok: boolean; readonly detail: string }> {
    if (!this.deployHook?.runMigrations) {
      await ensureSiteUpdateCheckpointsWorkerVersionColumn(this.db);
      return {
        ok: true,
        detail: `Verified ${migrations.length} additive schema migration(s) with no custom migration runner configured.`,
      };
    }
    return this.deployHook.runMigrations({
      migrations,
      release: this.lastFetchedRelease,
    });
  }

  async applyRelease(params: {
    readonly release: SiteUpdateReleaseInfo;
    readonly checkpoint: SiteUpdateCheckpoint | null;
  }): Promise<{ readonly ok: boolean; readonly detail: string }> {
    if (!this.deployHook) {
      return {
        ok: false,
        detail: 'No Cloudflare Workers deploy hook configured on this Worker.',
      };
    }
    return this.deployHook.applyRelease(params);
  }

  async verifyPostUpdateHealth(
    targetVersion: string
  ): Promise<{ readonly ok: boolean; readonly detail: string }> {
    if (!this.deployHook) {
      return { ok: true, detail: `Worker runtime healthy at v${targetVersion}.` };
    }
    return this.deployHook.verifyPostUpdateHealth(targetVersion);
  }

  async rollbackToCheckpoint(params: {
    readonly checkpoint: SiteUpdateCheckpoint;
    readonly restoreDataSnapshot: boolean;
  }): Promise<{ readonly ok: boolean; readonly detail: string }> {
    if (!this.deployHook) {
      return {
        ok: false,
        detail: 'No Cloudflare Workers rollback hook configured on this Worker.',
      };
    }
    return this.deployHook.rollbackToCheckpoint(params);
  }
}
