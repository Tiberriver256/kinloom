import { type KinloomSiteConfig, parseKinloomConfig } from '@kinloom/core';
import type { D1Database } from '../../types.js';
import { ensureCachedAdditiveColumns, withTransientD1Retry } from './sqlHelpers.js';

export const SITE_RUNTIME_CONFIG_DDL = `CREATE TABLE IF NOT EXISTS site_runtime_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  site_config_json TEXT NOT NULL,
  worker_options_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
)`;

export interface PersistedWorkerRuntimeOptions {
  readonly archiveMode?: 'public' | 'private';
  readonly enabledBuiltinPluginIds?: readonly string[];
  readonly hasCustomServerPlugins?: boolean;
  readonly customServerPluginIds?: readonly string[];
  readonly hasOgImageRasterizer?: boolean;
  readonly compatibilityDate?: string | null;
  readonly siteOrigin?: string | null;
}

export interface PersistedSiteRuntimeRecord {
  readonly siteConfig: KinloomSiteConfig;
  readonly workerOptions: PersistedWorkerRuntimeOptions;
  readonly updatedAt: string;
}

interface SiteRuntimeConfigRow {
  site_config_json?: unknown;
  worker_options_json?: unknown;
  updated_at?: unknown;
}

interface RawWorkerRuntimeOptions {
  readonly archiveMode?: unknown;
  readonly enabledBuiltinPluginIds?: unknown;
  readonly hasCustomServerPlugins?: unknown;
  readonly customServerPluginIds?: unknown;
  readonly hasOgImageRasterizer?: unknown;
  readonly compatibilityDate?: unknown;
  readonly siteOrigin?: unknown;
}

const verifiedCheckpointColumnDbs = new WeakSet<D1Database>();

export function isSiteUpdateCheckpointsWorkerVersionColumnVerified(db: D1Database): boolean {
  return verifiedCheckpointColumnDbs.has(db);
}

export function markSiteUpdateCheckpointsWorkerVersionColumnVerified(db: D1Database): void {
  verifiedCheckpointColumnDbs.add(db);
}

function isRawOptionsObject(value: unknown): value is RawWorkerRuntimeOptions {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseWorkerRuntimeOptions(rawJson: string): PersistedWorkerRuntimeOptions {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!isRawOptionsObject(parsed)) {
      return {};
    }
    const archiveMode =
      parsed.archiveMode === 'public' || parsed.archiveMode === 'private' ? parsed.archiveMode : undefined;
    const enabledBuiltinPluginIds = Array.isArray(parsed.enabledBuiltinPluginIds)
      ? parsed.enabledBuiltinPluginIds.filter(
          (item): item is string => typeof item === 'string' && item.trim().length > 0
        )
      : undefined;
    const customServerPluginIds = Array.isArray(parsed.customServerPluginIds)
      ? parsed.customServerPluginIds.filter(
          (item): item is string => typeof item === 'string' && item.trim().length > 0
        )
      : undefined;
    const hasCustomServerPlugins =
      typeof parsed.hasCustomServerPlugins === 'boolean' ? parsed.hasCustomServerPlugins : undefined;
    const hasOgImageRasterizer =
      typeof parsed.hasOgImageRasterizer === 'boolean' ? parsed.hasOgImageRasterizer : undefined;
    const compatibilityDate =
      typeof parsed.compatibilityDate === 'string' && parsed.compatibilityDate.trim().length > 0
        ? parsed.compatibilityDate.trim()
        : parsed.compatibilityDate === null
          ? null
          : undefined;
    let siteOrigin: string | null | undefined;
    if (typeof parsed.siteOrigin === 'string' && parsed.siteOrigin.trim().length > 0) {
      try {
        const parsedOrigin = new URL(parsed.siteOrigin.trim());
        if (parsedOrigin.protocol === 'https:') {
          siteOrigin = parsedOrigin.origin;
        }
      } catch {
        siteOrigin = undefined;
      }
    } else if (parsed.siteOrigin === null) {
      siteOrigin = null;
    }

    return {
      ...(archiveMode !== undefined ? { archiveMode } : {}),
      ...(enabledBuiltinPluginIds !== undefined ? { enabledBuiltinPluginIds } : {}),
      ...(hasCustomServerPlugins !== undefined ? { hasCustomServerPlugins } : {}),
      ...(customServerPluginIds !== undefined ? { customServerPluginIds } : {}),
      ...(hasOgImageRasterizer !== undefined ? { hasOgImageRasterizer } : {}),
      ...(compatibilityDate !== undefined ? { compatibilityDate } : {}),
      ...(siteOrigin !== undefined ? { siteOrigin } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * Idempotently ensures `worker_version_id TEXT` exists on `site_update_checkpoints`
 * for sites upgrading from `0.95.x`–`0.97.x` that applied an earlier `0009_site_updates.sql`
 * before `worker_version_id` was added.
 */
export async function ensureSiteUpdateCheckpointsWorkerVersionColumn(db: D1Database): Promise<boolean> {
  return ensureCachedAdditiveColumns(db, verifiedCheckpointColumnDbs, 'site_update_checkpoints', [
    {
      name: 'worker_version_id',
      alterSql: 'ALTER TABLE site_update_checkpoints ADD COLUMN worker_version_id TEXT',
    },
  ]);
}

const runtimeConfigWriteVersionByDb = new WeakMap<D1Database, number>();

export function getRuntimeConfigWriteVersion(db: D1Database): number {
  return runtimeConfigWriteVersionByDb.get(db) ?? 0;
}

/**
 * Persists `siteConfig` and serializable Worker runtime options into D1 `site_runtime_config`
 * so self-contained pre-built Worker bundles retain exact site identity and enabled built-in plugins.
 */
export async function persistSiteRuntimeConfig(
  db: D1Database,
  params: {
    readonly siteConfig: KinloomSiteConfig;
    readonly workerOptions?: PersistedWorkerRuntimeOptions;
    readonly updatedAt: string;
  },
  options?: { readonly createTableIfMissing?: boolean }
): Promise<boolean> {
  try {
    if (options?.createTableIfMissing) {
      await db.prepare(SITE_RUNTIME_CONFIG_DDL).run();
    }
    const siteConfigJson = JSON.stringify(params.siteConfig);
    const workerOptionsJson = JSON.stringify(params.workerOptions ?? {});
    await withTransientD1Retry(() =>
      db
        .prepare(
          `INSERT INTO site_runtime_config (id, site_config_json, worker_options_json, updated_at)
           VALUES (1, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             site_config_json = excluded.site_config_json,
             worker_options_json = excluded.worker_options_json,
             updated_at = excluded.updated_at`
        )
        .bind(siteConfigJson, workerOptionsJson, params.updatedAt)
        .run()
    );
    runtimeConfigWriteVersionByDb.set(db, (runtimeConfigWriteVersionByDb.get(db) ?? 0) + 1);
    return true;
  } catch {
    return false;
  }
}

/**
 * Lightweight multi-isolate watermark probe returning only `updated_at` from `site_runtime_config`
 * (avoiding transfer, JSON.parse, and Zod validation of the full `site_config_json` blob on warm requests).
 */
export async function loadSiteRuntimeConfigUpdatedAt(db: D1Database): Promise<string | null> {
  try {
    const row = await withTransientD1Retry(() =>
      db.prepare('SELECT updated_at FROM site_runtime_config WHERE id = 1').first<{ updated_at?: unknown }>()
    );
    if (!row || typeof row.updated_at !== 'string') {
      return null;
    }
    return row.updated_at;
  } catch {
    return null;
  }
}

/**
 * Reads persisted `siteConfig` and Worker runtime options from D1 `site_runtime_config`.
 * Returns `null` cleanly if the table has not been migrated yet or contains no valid row.
 */
export async function loadSiteRuntimeConfig(db: D1Database): Promise<PersistedSiteRuntimeRecord | null> {
  try {
    const row = await withTransientD1Retry(() =>
      db
        .prepare(
          'SELECT site_config_json, worker_options_json, updated_at FROM site_runtime_config WHERE id = 1'
        )
        .first<SiteRuntimeConfigRow>()
    );
    if (!row || typeof row.site_config_json !== 'string' || row.site_config_json.trim().length === 0) {
      return null;
    }
    const rawConfig: unknown = JSON.parse(row.site_config_json);
    const siteConfig = parseKinloomConfig(rawConfig);
    const workerOptions =
      typeof row.worker_options_json === 'string' ? parseWorkerRuntimeOptions(row.worker_options_json) : {};
    const updatedAt = typeof row.updated_at === 'string' ? row.updated_at : '';
    return {
      siteConfig,
      workerOptions,
      updatedAt,
    };
  } catch {
    return null;
  }
}
