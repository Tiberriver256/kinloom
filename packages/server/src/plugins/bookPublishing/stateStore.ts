import {
  type BookBackendBuildStatus,
  BookBackendBuildStatusSchema,
  type BookPublishedManifest,
  BookPublishedManifestSchema,
  type PluginDatabasePort,
  type PluginSqlMigration,
} from '@kinloom/core';

export const BOOK_PUBLISHING_STATE_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS plugin_book_publishing_state (
  singleton_key TEXT PRIMARY KEY,
  published_content_hash TEXT,
  published_engine_version TEXT,
  synced_plugin_version TEXT,
  last_build_status TEXT NOT NULL DEFAULT 'idle',
  last_build_at TEXT,
  manifest_json TEXT,
  updated_at TEXT NOT NULL
);
`.trim();

export const BOOK_PUBLISHING_STATE_MIGRATION: PluginSqlMigration = {
  version: 2,
  id: '0002_book_publishing_state',
  description:
    'Create plugin_book_publishing_state table to track published content hashes, synced plugin versions, and prebuilt book manifests.',
  sql: BOOK_PUBLISHING_STATE_MIGRATION_SQL,
};

export interface BookPublishingStateRecord {
  readonly publishedContentHash: string | null;
  readonly publishedEngineVersion: string | null;
  readonly syncedPluginVersion: string | null;
  readonly lastBuildStatus: BookBackendBuildStatus;
  readonly lastBuildAt: string | null;
  readonly manifest: BookPublishedManifest | null;
  readonly updatedAt: string;
}

export interface BookPublishingStatePatch {
  readonly publishedContentHash?: string | null | undefined;
  readonly publishedEngineVersion?: string | null | undefined;
  readonly syncedPluginVersion?: string | null | undefined;
  readonly lastBuildStatus?: BookBackendBuildStatus | undefined;
  readonly lastBuildAt?: string | null | undefined;
  readonly manifest?: BookPublishedManifest | null | undefined;
  readonly updatedAt: string;
}

export interface BookPublishingStateStore {
  readonly adapterKind: string;
  getState(): Promise<BookPublishingStateRecord | null>;
  saveState(patch: BookPublishingStatePatch): Promise<BookPublishingStateRecord>;
}

const SINGLETON_KEY = 'default';

function mergeState(
  existing: BookPublishingStateRecord | null,
  patch: BookPublishingStatePatch
): BookPublishingStateRecord {
  return {
    publishedContentHash:
      patch.publishedContentHash !== undefined
        ? patch.publishedContentHash
        : (existing?.publishedContentHash ?? null),
    publishedEngineVersion:
      patch.publishedEngineVersion !== undefined
        ? patch.publishedEngineVersion
        : (existing?.publishedEngineVersion ?? null),
    syncedPluginVersion:
      patch.syncedPluginVersion !== undefined
        ? patch.syncedPluginVersion
        : (existing?.syncedPluginVersion ?? null),
    lastBuildStatus: patch.lastBuildStatus ?? existing?.lastBuildStatus ?? 'idle',
    lastBuildAt: patch.lastBuildAt !== undefined ? patch.lastBuildAt : (existing?.lastBuildAt ?? null),
    manifest: patch.manifest !== undefined ? patch.manifest : (existing?.manifest ?? null),
    updatedAt: patch.updatedAt,
  };
}

function parseRow(raw: Record<string, unknown>): BookPublishingStateRecord {
  const statusParsed = BookBackendBuildStatusSchema.safeParse(raw['last_build_status']);
  const manifestRaw = typeof raw['manifest_json'] === 'string' ? raw['manifest_json'] : null;
  let manifest: BookPublishedManifest | null = null;
  if (manifestRaw) {
    const parsed = BookPublishedManifestSchema.safeParse(JSON.parse(manifestRaw));
    if (parsed.success) {
      manifest = parsed.data;
    }
  }
  return {
    publishedContentHash:
      typeof raw['published_content_hash'] === 'string' ? raw['published_content_hash'] : null,
    publishedEngineVersion:
      typeof raw['published_engine_version'] === 'string' ? raw['published_engine_version'] : null,
    syncedPluginVersion:
      typeof raw['synced_plugin_version'] === 'string' ? raw['synced_plugin_version'] : null,
    lastBuildStatus: statusParsed.success ? statusParsed.data : 'idle',
    lastBuildAt: typeof raw['last_build_at'] === 'string' ? raw['last_build_at'] : null,
    manifest,
    updatedAt: typeof raw['updated_at'] === 'string' ? raw['updated_at'] : new Date(0).toISOString(),
  };
}

export class InMemoryBookPublishingStateStore implements BookPublishingStateStore {
  readonly adapterKind = 'in-memory';
  private state: BookPublishingStateRecord | null = null;

  async getState(): Promise<BookPublishingStateRecord | null> {
    return this.state;
  }

  async saveState(patch: BookPublishingStatePatch): Promise<BookPublishingStateRecord> {
    this.state = mergeState(this.state, patch);
    return this.state;
  }
}

export class SqlBookPublishingStateStore implements BookPublishingStateStore {
  readonly adapterKind: string;

  constructor(
    private readonly db: PluginDatabasePort,
    private readonly fallback: BookPublishingStateStore
  ) {
    this.adapterKind = db.adapterKind;
  }

  async getState(): Promise<BookPublishingStateRecord | null> {
    try {
      const rows = await this.db.query(
        `SELECT published_content_hash, published_engine_version, synced_plugin_version,
                last_build_status, last_build_at, manifest_json, updated_at
         FROM plugin_book_publishing_state
         WHERE singleton_key = ?
         LIMIT 1`,
        [SINGLETON_KEY],
        parseRow
      );
      return rows[0] ?? null;
    } catch {
      return this.fallback.getState();
    }
  }

  async saveState(patch: BookPublishingStatePatch): Promise<BookPublishingStateRecord> {
    const existing = await this.getState();
    const next = mergeState(existing, patch);
    try {
      await this.db.run(
        `INSERT INTO plugin_book_publishing_state (
          singleton_key, published_content_hash, published_engine_version, synced_plugin_version,
          last_build_status, last_build_at, manifest_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(singleton_key) DO UPDATE SET
          published_content_hash = excluded.published_content_hash,
          published_engine_version = excluded.published_engine_version,
          synced_plugin_version = excluded.synced_plugin_version,
          last_build_status = excluded.last_build_status,
          last_build_at = excluded.last_build_at,
          manifest_json = excluded.manifest_json,
          updated_at = excluded.updated_at`,
        [
          SINGLETON_KEY,
          next.publishedContentHash,
          next.publishedEngineVersion,
          next.syncedPluginVersion,
          next.lastBuildStatus,
          next.lastBuildAt,
          next.manifest ? JSON.stringify(next.manifest) : null,
          next.updatedAt,
        ]
      );
    } catch {
      await this.fallback.saveState(patch);
    }
    return next;
  }
}
