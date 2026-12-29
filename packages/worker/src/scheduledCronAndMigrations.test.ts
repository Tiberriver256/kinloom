import { type KinloomSiteConfig, parseKinloomConfig } from '@kinloom/core';
import {
  FixedClock,
  type KinloomServerPlugin,
  type KinloomServerPluginScheduledContext,
  type SiteUpdatePort,
} from '@kinloom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  BOOK_PUBLISHING_PLUGIN_ID,
  BUILTIN_SERVER_PLUGIN_IDS,
  createCloudflareWorker,
  createLazyD1PluginMigrator,
  type D1Database,
  type ExecutionContext,
  ensureD1SchemaBootstrapped,
  type KinloomWorkerEnv,
  MCP_SERVER_PLUGIN_ID,
  PRONUNCIATION_PLUGIN_ID,
  type R2Bucket,
  RECIPES_PLUGIN_ID,
  type ScheduledController,
  WEEKLY_DIGEST_PLUGIN_ID,
} from './index.js';
import {
  ALWAYS_MOUNTED_OFF_BY_DEFAULT_BUILTIN_PLUGIN_IDS,
  createSelfHostedCloudflareWorker,
  resolveEnabledBuiltinPluginIds,
} from './selfHostedEntry.js';
import { createMiniflareWorker } from './testing/createMiniflareWorker.js';

function makeSiteConfig(plugins?: string[]): KinloomSiteConfig {
  return parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_ARCHIVE',
    },
    ...(plugins ? { plugins } : {}),
  });
}

function makeController(cron = '0 * * * *', isoTime = '2026-12-06T14:00:00Z'): ScheduledController {
  return {
    cron,
    scheduledTime: Date.parse(isoTime),
    noRetry: vi.fn(),
  };
}

function makeStubSiteUpdatePort(overrides: Partial<SiteUpdatePort> = {}): SiteUpdatePort {
  return {
    supportsLiveApply: true,
    getPolicy: async () => ({
      mode: 'manual',
      channel: 'stable',
      auto_backup_before_update: true,
      auto_rollback_on_health_failure: true,
      maintenance_window_utc: '03:00-04:00',
      updated_at: null,
      updated_by: null,
    }),
    savePolicy: async (policy: unknown) => policy,
    listRuns: async () => [],
    recordRun: async () => {},
    listCheckpoints: async () => [],
    createCheckpoint: async () => {
      throw new Error('not implemented');
    },
    fetchLatestRelease: async () => {
      throw new Error('not implemented');
    },
    ...overrides,
  } as unknown as SiteUpdatePort;
}

const SAMPLE_PLUGIN_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS plugin_cron_demo_items (
  item_id TEXT PRIMARY KEY,
  note TEXT NOT NULL
);
`;

async function listPluginTables(db: D1Database, prefix: string): Promise<string[]> {
  const res = await db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE ? ORDER BY name ASC")
    .bind(`${prefix}%`)
    .all<{ name: string }>();
  return res.results.map((r) => r.name);
}

describe('P2a.3: Worker cron isolation, off-by-default mounting & lazy runtime plugin migrations', () => {
  const mf = createMiniflareWorker({
    d1Databases: {
      DB_CRON_MANUAL: 'p2a3-cron-manual',
      DB_CRON_SKIP: 'p2a3-cron-skip',
      DB_LAZY_FETCH: 'p2a3-lazy-fetch',
      DB_LAZY_ACTIVATE: 'p2a3-lazy-activate',
      DB_LAZY_CRON: 'p2a3-lazy-cron',
      DB_MIGRATOR_UNIT: 'p2a3-migrator-unit',
      DB_BG_CATCHUP: 'p2a3-bg-catchup',
    },
    r2Buckets: ['MEDIA_BUCKET'],
  });

  let bucket: R2Bucket;

  beforeAll(async () => {
    bucket = (await mf.getR2Bucket('MEDIA_BUCKET')) as unknown as R2Bucket;
  });

  afterAll(async () => {
    await mf.dispose();
  });

  describe('scheduled() stage isolation & lazy dependency construction', () => {
    it('runs plugin onScheduled hooks even when site update policy is manual, outside maintenance window, or throwing', async () => {
      const db = (await mf.getD1Database('DB_CRON_MANUAL')) as unknown as D1Database;
      const clock = new FixedClock('2026-12-06T14:00:00Z');
      const capturedContexts: KinloomServerPluginScheduledContext[] = [];
      const pluginErrors: Array<{ pluginId: string; error: unknown }> = [];
      const waitUntilCalls: Array<Promise<unknown>> = [];
      const ctx: ExecutionContext = {
        waitUntil(promise) {
          waitUntilCalls.push(promise);
        },
        passThroughOnException: vi.fn(),
      };

      const failingPlugin: KinloomServerPlugin = {
        id: 'test-failing-cron',
        name: 'Failing Cron Plugin',
        async onScheduled() {
          throw new Error('simulated plugin failure');
        },
      };

      const healthyPlugin: KinloomServerPlugin = {
        id: 'test-healthy-cron',
        name: 'Healthy Cron Plugin',
        databaseNamespace: 'cron_demo',
        migrations: [
          {
            version: 1,
            id: '0001_init',
            description: 'Create cron demo items table',
            sql: SAMPLE_PLUGIN_MIGRATION_SQL,
          },
        ],
        async onScheduled(scheduledCtx) {
          capturedContexts.push(scheduledCtx);
          scheduledCtx.waitUntil?.(Promise.resolve('bg-work'));
          await scheduledCtx.pluginDb?.run(
            'INSERT INTO plugin_cron_demo_items (item_id, note) VALUES (?, ?)',
            ['tick_1', scheduledCtx.cron]
          );
        },
      };

      // Case 1: manual site-update policy must NOT block plugin onScheduled
      const manualWorker = createCloudflareWorker({
        siteConfig: makeSiteConfig(),
        plugins: [failingPlugin, healthyPlugin],
        clock,
        autoBootstrapD1: true,
        siteUpdatePort: makeStubSiteUpdatePort({
          getPolicy: async () => ({
            mode: 'manual',
            channel: 'stable',
            auto_backup_before_update: true,
            auto_rollback_on_health_failure: true,
            maintenance_window_utc: '03:00-04:00',
            updated_at: null,
            updated_by: null,
          }),
        }),
        onPluginError(pluginId, error) {
          pluginErrors.push({ pluginId, error });
        },
      });

      const env: KinloomWorkerEnv = {
        DB: db,
        MEDIA_BUCKET: bucket,
        SESSION_SECRET: 'test-session-secret-at-least-32-chars-long',
        ARCHIVE_MODE: 'private',
        SITE_ORIGIN: 'https://alder.example.org',
      };

      await manualWorker.scheduled?.(makeController('0 * * * *', '2026-12-06T14:00:00Z'), env, ctx);

      expect(pluginErrors).toHaveLength(1);
      expect(pluginErrors[0]?.pluginId).toBe('test-failing-cron');
      expect(capturedContexts).toHaveLength(1);
      expect(capturedContexts[0]?.cron).toBe('0 * * * *');
      expect(capturedContexts[0]?.mode).toBe('private');
      expect(capturedContexts[0]?.siteOrigin).toBe('https://alder.example.org');
      expect(typeof capturedContexts[0]?.derivePluginSigningKey).toBe('function');
      expect(waitUntilCalls).toHaveLength(1);

      // Verify lazy migration created plugin_cron_demo_items and the hook wrote to it
      const row = await db
        .prepare('SELECT item_id, note FROM plugin_cron_demo_items WHERE item_id = ?')
        .bind('tick_1')
        .first<{ item_id: string; note: string }>();
      expect(row).toEqual({ item_id: 'tick_1', note: '0 * * * *' });

      // Case 2: throwing siteUpdatePort.getPolicy() must NOT starve plugin onScheduled
      let secondTickRan = false;
      const throwingSiteUpdateWorker = createCloudflareWorker({
        siteConfig: makeSiteConfig(),
        plugins: [
          {
            id: 'test-resilient-cron',
            name: 'Resilient Cron',
            async onScheduled() {
              secondTickRan = true;
            },
          },
        ],
        clock,
        autoBootstrapD1: true,
        siteUpdatePort: makeStubSiteUpdatePort({
          getPolicy: async () => {
            throw new Error('simulated site_update_policy D1 failure');
          },
        }),
      });

      await throwingSiteUpdateWorker.scheduled?.(makeController(), env, ctx);
      expect(secondTickRan).toBe(true);
    });

    it('performs zero plugin work and skips lazy plugin dependencies when no mounted plugin defines onScheduled', async () => {
      const db = (await mf.getD1Database('DB_CRON_SKIP')) as unknown as D1Database;
      const clock = new FixedClock('2026-12-06T14:00:00Z');
      const forPluginSpy = vi.fn();

      const nonScheduledPluginWithMigrations: KinloomServerPlugin = {
        id: 'test-http-only-plugin',
        name: 'HTTP Only Plugin',
        databaseNamespace: 'cron_demo',
        migrations: [
          {
            version: 1,
            id: '0001_init',
            description: 'Create cron demo items table',
            sql: SAMPLE_PLUGIN_MIGRATION_SQL,
          },
        ],
      };

      const worker = createCloudflareWorker({
        siteConfig: makeSiteConfig(),
        plugins: [nonScheduledPluginWithMigrations],
        clock,
        autoBootstrapD1: true,
        siteUpdatePort: makeStubSiteUpdatePort(),
        pluginDatabaseFactory: {
          adapterKind: 'd1',
          forPlugin: forPluginSpy,
        },
      });

      const env: KinloomWorkerEnv = {
        DB: db,
        MEDIA_BUCKET: bucket,
        SESSION_SECRET: 'test-session-secret-at-least-32-chars-long',
      };

      await worker.scheduled?.(makeController(), env);

      // Zero plugin DB factory calls and zero plugin tables created during scheduled()
      expect(forPluginSpy).not.toHaveBeenCalled();
      expect(await listPluginTables(db, 'plugin_cron_demo_')).toEqual([]);
    });
  });

  describe('resolveEnabledBuiltinPluginIds() off-by-default seeding & cache fingerprint', () => {
    it('seeds ALWAYS_MOUNTED_OFF_BY_DEFAULT_BUILTIN_PLUGIN_IDS across ALL resolution branches', () => {
      // 1) preferSiteConfigPlugins: true with explicit siteConfig.plugins
      const fromPreferExplicit = resolveEnabledBuiltinPluginIds({
        siteConfig: makeSiteConfig(['pronunciation']),
        persistedPluginIds: [RECIPES_PLUGIN_ID],
        preferSiteConfigPlugins: true,
      });
      expect(fromPreferExplicit).toEqual([
        PRONUNCIATION_PLUGIN_ID,
        MCP_SERVER_PLUGIN_ID,
        WEEKLY_DIGEST_PLUGIN_ID,
      ]);
      for (const id of ALWAYS_MOUNTED_OFF_BY_DEFAULT_BUILTIN_PLUGIN_IDS) {
        expect(fromPreferExplicit).toContain(id);
      }

      // 2) explicit siteConfig.plugins without persistedPluginIds
      const fromExplicitOnly = resolveEnabledBuiltinPluginIds({
        siteConfig: makeSiteConfig(['book-publishing']),
      });
      expect(fromExplicitOnly).toEqual([
        BOOK_PUBLISHING_PLUGIN_ID,
        MCP_SERVER_PLUGIN_ID,
        WEEKLY_DIGEST_PLUGIN_ID,
      ]);

      // 3) persistedPluginIds branch
      const fromPersisted = resolveEnabledBuiltinPluginIds({
        siteConfig: makeSiteConfig(),
        persistedPluginIds: ['recipes'],
      });
      expect(fromPersisted).toEqual([RECIPES_PLUGIN_ID, MCP_SERVER_PLUGIN_ID, WEEKLY_DIGEST_PLUGIN_ID]);

      // 4) unknown-only siteConfig.plugins still falls back to all BUILTIN_SERVER_PLUGIN_IDS
      const fromUnknownFallback = resolveEnabledBuiltinPluginIds({
        siteConfig: makeSiteConfig(['totally-unknown-plugin']),
      });
      expect(fromUnknownFallback).toEqual([...BUILTIN_SERVER_PLUGIN_IDS]);
    });

    it('accepts optional RESEND_API_KEY and RESEND_WEBHOOK_SECRET in KinloomWorkerEnv and handles cache fingerprint updates cleanly', async () => {
      const db = (await mf.getD1Database('DB_CRON_SKIP')) as unknown as D1Database;
      const selfHosted = createSelfHostedCloudflareWorker({
        clock: new FixedClock('2026-12-06T14:00:00Z'),
      });
      const baseEnv: KinloomWorkerEnv = {
        DB: db,
        MEDIA_BUCKET: bucket,
        SESSION_SECRET: 'test-session-secret-at-least-32-chars-long',
        ARCHIVE_MODE: 'public',
      };

      const res1 = await selfHosted.fetch(new Request('https://alder.example.org/api/health'), baseEnv);
      expect(res1.status).toBe(200);

      const res2 = await selfHosted.fetch(new Request('https://alder.example.org/api/health'), {
        ...baseEnv,
        RESEND_API_KEY: 're_test_12345',
        RESEND_WEBHOOK_SECRET: 'whsec_test_12345',
      });
      expect(res2.status).toBe(200);
    });
  });

  describe('lazy per-isolate idempotent runD1PluginMigrations (WeakSet<D1Database>)', () => {
    it('defers plugin migrations on core requests and runs them lazily once on first plugin route access', async () => {
      const db = (await mf.getD1Database('DB_LAZY_FETCH')) as unknown as D1Database;
      const clock = new FixedClock('2026-12-06T14:00:00Z');

      const pluginWithTable: KinloomServerPlugin = {
        id: 'test-lazy-plugin',
        name: 'Lazy Plugin',
        databaseNamespace: 'cron_demo',
        migrations: [
          {
            version: 1,
            id: '0001_init',
            description: 'Create cron demo items table',
            sql: SAMPLE_PLUGIN_MIGRATION_SQL,
          },
        ],
        routes: [
          {
            method: 'GET',
            pathPrefix: '/api/plugins/lazy-demo/ping',
            minRole: 'public',
            async handle(ctx) {
              const rows = await ctx.pluginDb?.query('SELECT item_id FROM plugin_cron_demo_items', [], (r) =>
                String(r['item_id'])
              );
              return Response.json({ ok: true, count: rows?.length ?? 0 });
            },
          },
        ],
      };

      const worker = createCloudflareWorker({
        siteConfig: makeSiteConfig(),
        plugins: [pluginWithTable],
        clock,
        autoBootstrapD1: true,
      });

      const env: KinloomWorkerEnv = {
        DB: db,
        MEDIA_BUCKET: bucket,
        SESSION_SECRET: 'test-session-secret-at-least-32-chars-long',
        ARCHIVE_MODE: 'public',
      };

      // 1) Non-plugin request bootstraps core D1 but does NOT create plugin tables
      const healthRes = await worker.fetch(new Request('https://alder.example.org/api/health'), env);
      expect(healthRes.status).toBe(200);
      expect(await listPluginTables(db, 'plugin_cron_demo_')).toEqual([]);

      // 2) First plugin route access triggers lazy runD1PluginMigrations and creates the table
      const pingRes1 = await worker.fetch(
        new Request('https://alder.example.org/api/plugins/lazy-demo/ping'),
        env
      );
      expect(pingRes1.status).toBe(200);
      expect(await pingRes1.json()).toEqual({ ok: true, count: 0 });
      expect(await listPluginTables(db, 'plugin_cron_demo_')).toEqual(['plugin_cron_demo_items']);

      // 3) Second plugin route access hits WeakSet<D1Database> memoization without re-querying plugin_migrations
      const prepareSpy = vi.spyOn(db, 'prepare');
      const pingRes2 = await worker.fetch(
        new Request('https://alder.example.org/api/plugins/lazy-demo/ping'),
        env
      );
      expect(pingRes2.status).toBe(200);
      const migrationLedgerQueries = prepareSpy.mock.calls.filter(([sql]) =>
        sql.includes('plugin_migrations')
      );
      expect(migrationLedgerQueries).toHaveLength(0);
      prepareSpy.mockRestore();
    });

    it('runs lazy plugin migrations on plugin-settings activation paths too', async () => {
      const db = (await mf.getD1Database('DB_LAZY_ACTIVATE')) as unknown as D1Database;
      const clock = new FixedClock('2026-12-06T14:00:00Z');

      const pluginWithTable: KinloomServerPlugin = {
        id: 'test-activate-plugin',
        name: 'Activate Plugin',
        databaseNamespace: 'cron_demo',
        migrations: [
          {
            version: 1,
            id: '0001_init',
            description: 'Create cron demo items table',
            sql: SAMPLE_PLUGIN_MIGRATION_SQL,
          },
        ],
      };

      const worker = createCloudflareWorker({
        siteConfig: makeSiteConfig(),
        plugins: [pluginWithTable],
        clock,
        autoBootstrapD1: true,
      });

      const env: KinloomWorkerEnv = {
        DB: db,
        MEDIA_BUCKET: bucket,
        SESSION_SECRET: 'test-session-secret-at-least-32-chars-long',
        ARCHIVE_MODE: 'private',
      };

      // Accessing /api/admin/plugin-settings triggers lazy migration even before auth rejection
      const res = await worker.fetch(
        new Request('https://alder.example.org/api/admin/plugin-settings/test-activate-plugin'),
        env
      );
      expect(res.status).toBe(401);
      expect(await listPluginTables(db, 'plugin_cron_demo_')).toEqual(['plugin_cron_demo_items']);
    });

    it('createLazyD1PluginMigrator isolates concurrent cold calls per request, memoizes per D1Database, and retries after failure', async () => {
      const db = (await mf.getD1Database('DB_MIGRATOR_UNIT')) as unknown as D1Database;
      const clock = new FixedClock('2026-12-06T14:00:00Z');
      const migrator = createLazyD1PluginMigrator();
      const plugins = [
        {
          id: 'test-coalesce-plugin',
          databaseNamespace: 'cron_demo',
          migrations: [
            {
              version: 1,
              id: '0001_init',
              description: 'Create cron demo items table',
              sql: SAMPLE_PLUGIN_MIGRATION_SQL,
            },
          ],
        },
      ];

      // Before core bootstrap (no plugin_migrations table), migrator fails and does NOT poison WeakSet
      await expect(migrator(db, plugins, clock)).rejects.toThrow();

      // Bootstrap core schema, then invoke two concurrent cold calls -> both execute independently and converge cleanly
      await ensureD1SchemaBootstrapped(db);
      const [first, second] = await Promise.all([migrator(db, plugins, clock), migrator(db, plugins, clock)]);
      expect(first).toBe(true);
      expect(second).toBe(true);
      expect(await listPluginTables(db, 'plugin_cron_demo_')).toEqual(['plugin_cron_demo_items']);

      // Third call hits WeakSet<D1Database> and returns false immediately with zero SQL
      const prepareSpy = vi.spyOn(db, 'prepare');
      expect(await migrator(db, plugins, clock)).toBe(false);
      expect(prepareSpy).not.toHaveBeenCalled();
      prepareSpy.mockRestore();
    });
  });

  describe('post-deploy background backfill catch-up on fetch()', () => {
    it('runs bounded catch-up via ctx.waitUntil at most once per isolate per D1Database when backfills are incomplete', async () => {
      const db = (await mf.getD1Database('DB_BG_CATCHUP')) as unknown as D1Database;
      await ensureD1SchemaBootstrapped(db);

      // Simulate an upgraded archive with pre-existing entities and stuck backfill_complete = 0
      await db
        .prepare(
          `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at)
           VALUES ('media', 'med_bg_1', NULL, '{"id":"med_bg_1","kind":"portrait","person_id":"per_bg_1","file":"/media/bg1.jpg","caption":"BG"}', 1, 1, NULL, '2026-12-06T12:00:00Z')`
        )
        .run();
      await db
        .prepare(
          `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at)
           VALUES ('narrative', 'nar_bg_1', 'nar-bg-1', '{"id":"nar_bg_1","slug":"nar-bg-1","title":"BG Story","subject_person_id":"per_bg_1","person_ids":[],"event_ids":[],"body_md":"BG"}', 2, 0, NULL, '2026-12-06T12:00:00Z')`
        )
        .run();
      await db
        .prepare(
          `UPDATE media_url_references_meta SET backfill_complete = 0, entity_cursor_type = NULL, entity_cursor_id = NULL WHERE id = 1`
        )
        .run();
      await db
        .prepare(
          `UPDATE portrait_media_links_meta SET backfill_complete = 0, entity_cursor_id = NULL WHERE id = 1`
        )
        .run();
      await db
        .prepare(
          `UPDATE reading_source_links_meta SET backfill_complete = 0, entity_cursor_type = NULL, entity_cursor_id = NULL WHERE id = 1`
        )
        .run();
      await db
        .prepare(
          `UPDATE person_narrative_links_meta SET backfill_complete = 0, entity_cursor_id = NULL WHERE id = 1`
        )
        .run();

      // Use a fresh wrapper object for D1Database so schema capabilities start fresh as on a new isolate deploy
      const isolateDb: D1Database = {
        prepare: (query) => db.prepare(query),
        batch: (statements) => db.batch(statements),
        exec: (query) => db.exec(query),
      };

      const worker = createCloudflareWorker({
        siteConfig: makeSiteConfig(),
        clock: new FixedClock('2026-12-06T15:00:00Z'),
        autoBootstrapD1: true,
      });
      const env: KinloomWorkerEnv = {
        DB: isolateDb,
        MEDIA_BUCKET: bucket,
        SESSION_SECRET: 'test-session-secret-at-least-32-chars-long',
        ARCHIVE_MODE: 'public',
      };

      // Request without ctx stays clean and does not poison the WeakSet
      const noCtxRes = await worker.fetch(new Request('https://alder.example.org/api/health'), env);
      expect(noCtxRes.status).toBe(200);

      // First request with ctx schedules exactly one background catch-up task
      const waitUntilCalls: Promise<unknown>[] = [];
      const ctx: ExecutionContext = {
        waitUntil(promise) {
          waitUntilCalls.push(promise);
        },
        passThroughOnException: vi.fn(),
      };
      const res1 = await worker.fetch(new Request('https://alder.example.org/api/health'), env, ctx);
      expect(res1.status).toBe(200);
      expect(waitUntilCalls).toHaveLength(1);
      await Promise.all(waitUntilCalls);

      // Both meta rows are now complete with NULL cursors and projected rows populated
      const mediaMeta = await db
        .prepare(
          'SELECT backfill_complete, entity_cursor_type, entity_cursor_id FROM media_url_references_meta WHERE id = 1'
        )
        .first<{
          backfill_complete: number;
          entity_cursor_type: string | null;
          entity_cursor_id: string | null;
        }>();
      expect(mediaMeta).toEqual({
        backfill_complete: 1,
        entity_cursor_type: null,
        entity_cursor_id: null,
      });

      const portraitMeta = await db
        .prepare('SELECT backfill_complete, entity_cursor_id FROM portrait_media_links_meta WHERE id = 1')
        .first<{ backfill_complete: number; entity_cursor_id: string | null }>();
      expect(portraitMeta).toEqual({
        backfill_complete: 1,
        entity_cursor_id: null,
      });

      const readingSourceMeta = await db
        .prepare(
          'SELECT backfill_complete, entity_cursor_type, entity_cursor_id FROM reading_source_links_meta WHERE id = 1'
        )
        .first<{
          backfill_complete: number;
          entity_cursor_type: string | null;
          entity_cursor_id: string | null;
        }>();
      expect(readingSourceMeta).toEqual({
        backfill_complete: 1,
        entity_cursor_type: null,
        entity_cursor_id: null,
      });

      const personNarrativeMeta = await db
        .prepare('SELECT backfill_complete, entity_cursor_id FROM person_narrative_links_meta WHERE id = 1')
        .first<{ backfill_complete: number; entity_cursor_id: string | null }>();
      expect(personNarrativeMeta).toEqual({
        backfill_complete: 1,
        entity_cursor_id: null,
      });

      const linkRow = await db
        .prepare('SELECT person_id, media_entity_id FROM portrait_media_links WHERE person_id = ?')
        .bind('per_bg_1')
        .first<{ person_id: string; media_entity_id: string }>();
      expect(linkRow).toEqual({ person_id: 'per_bg_1', media_entity_id: 'med_bg_1' });

      const narrativeLinkRow = await db
        .prepare('SELECT person_id, narrative_entity_id FROM person_narrative_links WHERE person_id = ?')
        .bind('per_bg_1')
        .first<{ person_id: string; narrative_entity_id: string }>();
      expect(narrativeLinkRow).toEqual({ person_id: 'per_bg_1', narrative_entity_id: 'nar_bg_1' });

      // Second request on the same isolate schedules zero additional catch-up tasks
      const res2 = await worker.fetch(new Request('https://alder.example.org/api/health'), env, ctx);
      expect(res2.status).toBe(200);
      expect(waitUntilCalls).toHaveLength(1);
    });
  });
});
