import {
  type BookBackendBuildStatus,
  BookBackendBuildStatusSchema,
  type BookPublishedManifest,
  BookPublishedManifestSchema,
  type PluginDatabasePort,
  type PluginSqlMigration,
} from '@kinloom/core';
import { z } from 'zod';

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

export const BOOK_PUBLISHING_HASH_CACHE_MIGRATION_SQL = `
ALTER TABLE plugin_book_publishing_state
  ADD COLUMN cached_content_hashes_json TEXT;
`.trim();

export const BOOK_PUBLISHING_HASH_CACHE_MIGRATION: PluginSqlMigration = {
  version: 3,
  id: '0003_book_publishing_hash_cache',
  description:
    'Add cached_content_hashes_json column to plugin_book_publishing_state for revision-and-config-keyed book content hash caching.',
  sql: BOOK_PUBLISHING_HASH_CACHE_MIGRATION_SQL,
};

export const BookContentHashCacheEntrySchema = z.object({
  headRevisionId: z.number().int().min(0),
  edition: z.enum(['public', 'private']),
  engineVersion: z.string().min(1),
  irSchemaVersion: z.string().min(1),
  configHash: z.string().min(1),
  contentHash: z.string().min(1),
  computedAt: z.string().min(1),
});

export type BookContentHashCacheEntry = z.infer<typeof BookContentHashCacheEntrySchema>;

export const BookContentHashCacheMapSchema = z.object({
  public: BookContentHashCacheEntrySchema.optional(),
  private: BookContentHashCacheEntrySchema.optional(),
});

export type BookContentHashCacheMap = Readonly<{
  readonly public?: BookContentHashCacheEntry | undefined;
  readonly private?: BookContentHashCacheEntry | undefined;
}>;

export interface BookPublishingStateRecord {
  readonly publishedContentHash: string | null;
  readonly publishedEngineVersion: string | null;
  readonly syncedPluginVersion: string | null;
  readonly lastBuildStatus: BookBackendBuildStatus;
  readonly lastBuildAt: string | null;
  readonly manifest: BookPublishedManifest | null;
  readonly cachedContentHashes: BookContentHashCacheMap;
  readonly updatedAt: string;
}

export interface BookPublishingStatePatch {
  readonly publishedContentHash?: string | null | undefined;
  readonly publishedEngineVersion?: string | null | undefined;
  readonly syncedPluginVersion?: string | null | undefined;
  readonly lastBuildStatus?: BookBackendBuildStatus | undefined;
  readonly lastBuildAt?: string | null | undefined;
  readonly manifest?: BookPublishedManifest | null | undefined;
  readonly cachedContentHashes?: BookContentHashCacheMap | undefined;
  readonly updatedAt: string;
}

export interface BookPublishingStateStore {
  readonly adapterKind: string;
  getState(): Promise<BookPublishingStateRecord | null>;
  saveState(patch: BookPublishingStatePatch): Promise<BookPublishingStateRecord>;
}

const SINGLETON_KEY = 'default';

function mergeCachedContentHashes(
  existing: BookContentHashCacheMap | undefined,
  patch: BookContentHashCacheMap | undefined
): BookContentHashCacheMap {
  if (!patch) {
    return existing ?? {};
  }
  const mergedPublic = patch.public !== undefined ? patch.public : existing?.public;
  const mergedPrivate = patch.private !== undefined ? patch.private : existing?.private;
  return {
    ...(mergedPublic !== undefined ? { public: mergedPublic } : {}),
    ...(mergedPrivate !== undefined ? { private: mergedPrivate } : {}),
  };
}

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
    cachedContentHashes: mergeCachedContentHashes(existing?.cachedContentHashes, patch.cachedContentHashes),
    updatedAt: patch.updatedAt,
  };
}

function parseCachedContentHashes(rawValue: unknown): BookContentHashCacheMap {
  if (typeof rawValue !== 'string' || rawValue.length === 0) {
    return {};
  }
  try {
    const parsed = BookContentHashCacheMapSchema.safeParse(JSON.parse(rawValue));
    if (parsed.success) {
      return {
        ...(parsed.data.public !== undefined ? { public: parsed.data.public } : {}),
        ...(parsed.data.private !== undefined ? { private: parsed.data.private } : {}),
      };
    }
  } catch {
    // Treat malformed JSON as an empty cache so callers recompute safely.
  }
  return {};
}

function isMissingHashCacheColumnError(error: unknown): boolean {
  const messages: string[] = [];
  if (error instanceof Error) {
    messages.push(error.message);
    if (error.cause instanceof Error) {
      messages.push(error.cause.message);
    } else if (typeof error.cause === 'string') {
      messages.push(error.cause);
    }
  } else if (typeof error === 'string') {
    messages.push(error);
  }
  return messages.some(
    (msg) =>
      /no such column:\s*cached_content_hashes_json/i.test(msg) ||
      /has no column named\s+cached_content_hashes_json/i.test(msg)
  );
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
    cachedContentHashes: parseCachedContentHashes(raw['cached_content_hashes_json']),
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
                last_build_status, last_build_at, manifest_json, updated_at,
                cached_content_hashes_json
         FROM plugin_book_publishing_state
         WHERE singleton_key = ?
         LIMIT 1`,
        [SINGLETON_KEY],
        parseRow
      );
      return rows[0] ?? null;
    } catch (error) {
      if (isMissingHashCacheColumnError(error)) {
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
      return this.fallback.getState();
    }
  }

  async saveState(patch: BookPublishingStatePatch): Promise<BookPublishingStateRecord> {
    const existing = await this.getState();
    const next = mergeState(existing, patch);
    const hasCachedHashes =
      next.cachedContentHashes.public !== undefined || next.cachedContentHashes.private !== undefined;
    const cachedHashesJson = hasCachedHashes ? JSON.stringify(next.cachedContentHashes) : null;
    const manifestJson = next.manifest ? JSON.stringify(next.manifest) : null;

    try {
      await this.db.run(
        `INSERT INTO plugin_book_publishing_state (
          singleton_key, published_content_hash, published_engine_version, synced_plugin_version,
          last_build_status, last_build_at, manifest_json, updated_at, cached_content_hashes_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(singleton_key) DO UPDATE SET
          published_content_hash = excluded.published_content_hash,
          published_engine_version = excluded.published_engine_version,
          synced_plugin_version = excluded.synced_plugin_version,
          last_build_status = excluded.last_build_status,
          last_build_at = excluded.last_build_at,
          manifest_json = excluded.manifest_json,
          updated_at = excluded.updated_at,
          cached_content_hashes_json = excluded.cached_content_hashes_json`,
        [
          SINGLETON_KEY,
          next.publishedContentHash,
          next.publishedEngineVersion,
          next.syncedPluginVersion,
          next.lastBuildStatus,
          next.lastBuildAt,
          manifestJson,
          next.updatedAt,
          cachedHashesJson,
        ]
      );
    } catch (error) {
      if (isMissingHashCacheColumnError(error)) {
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
              manifestJson,
              next.updatedAt,
            ]
          );
          return next;
        } catch {
          await this.fallback.saveState(patch);
          return next;
        }
      }
      await this.fallback.saveState(patch);
    }
    return next;
  }
}
