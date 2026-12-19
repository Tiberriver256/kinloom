import { asSha256Hex } from '@kinloom/core';
import { FixedClock } from '@kinloom/server';
import { afterAll, describe, expect, it } from 'vitest';
import { createMiniflareWorker } from '../../testing/createMiniflareWorker.js';
import type { D1Database } from '../../types.js';
import { runD1PluginMigrations } from '../d1PluginDatabase.js';
import { D1UserOnboardingStore } from '../d1UserOnboardingStore.js';
import { D1AccessAndTalkStore } from './accessAndTalkStore.js';
import {
  CORE_BOOTSTRAP_STATEMENTS,
  ensureD1SchemaBootstrapped,
  ensureMagicLinksNextPathColumn,
  ensureMediaUrlReferencesSchema,
  ensurePortraitMediaLinksSchema,
  ensureRevisionsChangesetColumns,
  ensureRevisionsTypeRevEntityIndex,
} from './autoBootstrap.js';
import { D1EntityReadStore } from './entityReadStore.js';
import { ensureSiteUpdateCheckpointsWorkerVersionColumn } from './runtimeConfigStore.js';
import { probeD1SchemaMigrationLevel } from './schemaProbe.js';

describe('ensureD1SchemaBootstrapped (Miniflare D1)', () => {
  const mf = createMiniflareWorker({
    d1Databases: {
      FRESH_DB: 'test-auto-bootstrap-db',
      LEGACY_0009_DB: 'test-auto-bootstrap-legacy-0009',
      LEGACY_0010_DB: 'test-auto-bootstrap-legacy-0010',
      LEGACY_0011_DB: 'test-auto-bootstrap-legacy-0011',
      LEGACY_0013_DB: 'test-auto-bootstrap-legacy-0013',
      LEGACY_0014_DB: 'test-auto-bootstrap-legacy-0014',
      LEGACY_0017_DB: 'test-auto-bootstrap-legacy-0017',
      LEGACY_0018_DB: 'test-auto-bootstrap-legacy-0018',
      LEGACY_MAGIC_FALLBACK_DB: 'test-auto-bootstrap-legacy-magic-fallback',
      PARITY_DB: 'test-auto-bootstrap-schema-parity',
    },
  });

  afterAll(async () => {
    await mf.dispose();
  });

  it('provisions all core D1 tables on an empty database and fast-paths on subsequent boots', async () => {
    const db = (await mf.getD1Database('FRESH_DB')) as unknown as D1Database;
    expect(await probeD1SchemaMigrationLevel(db)).toBeNull();

    const first = await ensureD1SchemaBootstrapped(db);
    expect(first.bootstrapped).toBe(true);
    expect(first.statementsExecuted).toBe(CORE_BOOTSTRAP_STATEMENTS.length);
    expect(await probeD1SchemaMigrationLevel(db)).toBe('0012_magic_link_next_path.sql');

    // Second call fast-paths with 0 statements executed
    const second = await ensureD1SchemaBootstrapped(db);
    expect(second.bootstrapped).toBe(false);
    expect(second.statementsExecuted).toBe(0);
  });

  it('matches canonical 0001-0011 schemas so D1UserOnboardingStore, D1EntityReadStore.listRevisions, and runD1PluginMigrations succeed', async () => {
    const db = (await mf.getD1Database('PARITY_DB')) as unknown as D1Database;
    const boot = await ensureD1SchemaBootstrapped(db);
    expect(boot.bootstrapped).toBe(true);

    // Verify previously missing tables, revision_batches, and all canonical indexes exist
    const objectsRes = await db
      .prepare("SELECT type, name FROM sqlite_master WHERE type IN ('table', 'index')")
      .all<{ type: string; name: string }>();
    const tableNames = new Set(objectsRes.results.filter((r) => r.type === 'table').map((r) => r.name));
    const indexNames = new Set(objectsRes.results.filter((r) => r.type === 'index').map((r) => r.name));

    expect(tableNames.has('pronunciation_lexicon')).toBe(true);
    expect(tableNames.has('page_visit_daily')).toBe(true);
    expect(tableNames.has('observability_cache_daily')).toBe(true);
    expect(tableNames.has('watchlists')).toBe(true);
    expect(tableNames.has('revision_batches')).toBe(true);
    expect(tableNames.has('media_url_references')).toBe(true);
    expect(tableNames.has('media_url_references_meta')).toBe(true);
    expect(tableNames.has('portrait_media_links')).toBe(true);
    expect(tableNames.has('portrait_media_links_meta')).toBe(true);
    expect(indexNames.has('idx_entities_active_slug')).toBe(true);
    expect(indexNames.has('idx_revisions_entity_history')).toBe(true);
    expect(indexNames.has('idx_kinship_active_edge')).toBe(true);
    expect(indexNames.has('idx_agent_tokens_hash')).toBe(true);
    expect(indexNames.has('idx_revision_batches_created')).toBe(true);
    expect(indexNames.has('idx_revision_batches_digest_window')).toBe(true);
    expect(indexNames.has('idx_revision_batches_group')).toBe(true);
    expect(indexNames.has('idx_revisions_standalone_created')).toBe(true);
    expect(indexNames.has('idx_revisions_created_at')).toBe(true);
    expect(indexNames.has('idx_revisions_reverted_target')).toBe(true);
    expect(indexNames.has('idx_revisions_type_rev_entity')).toBe(true);
    expect(indexNames.has('idx_media_url_references_dedupe')).toBe(true);
    expect(indexNames.has('idx_media_url_references_url')).toBe(true);
    expect(indexNames.has('idx_portrait_media_links_media')).toBe(true);
    expect(indexNames.has('idx_discussion_comments_author_created')).toBe(true);

    // Fresh bootstrap must seed media_url_references_meta and portrait_media_links_meta with backfill_complete = 1
    const seededMeta = await db
      .prepare(
        'SELECT id, backfilled_revision_id, backfill_complete FROM media_url_references_meta WHERE id = 1'
      )
      .first<{ id: number; backfilled_revision_id: number; backfill_complete: number }>();
    expect(seededMeta).toEqual({
      id: 1,
      backfilled_revision_id: 0,
      backfill_complete: 1,
    });
    const seededPortraitMeta = await db
      .prepare(
        'SELECT id, backfilled_revision_id, backfill_complete FROM portrait_media_links_meta WHERE id = 1'
      )
      .first<{ id: number; backfilled_revision_id: number; backfill_complete: number }>();
    expect(seededPortraitMeta).toEqual({
      id: 1,
      backfilled_revision_id: 0,
      backfill_complete: 1,
    });

    // 1. D1UserOnboardingStore succeeds against canonical user_onboarding_state schema
    const onboarding = new D1UserOnboardingStore(db);
    const marked = await onboarding.markFirstLoginIfUnset('steward@archive.example', '2026-12-04T12:00:00Z');
    expect(marked.email).toBe('steward@archive.example');
    expect(marked.first_login_pending).toBe(true);
    const reloaded = await onboarding.get('steward@archive.example');
    expect(reloaded?.state.checklist_visibility).toBe('collapsed');

    // 2. D1EntityReadStore.listRevisions succeeds with LEFT JOIN steward_reviews canonical columns
    await db
      .prepare(
        `INSERT INTO revisions (
          entity_type, entity_id, parent_revision_id, action, author_id, author_name,
          author_type, summary, has_primary_source, change_kind, include_in_digest,
          before_json, after_json, created_at
        ) VALUES ('person', 'per_1', NULL, 'create', 'steward@archive.example', 'Steward', 'human', 'Seed person', 1, 'addition', 1, NULL, '{}', '2026-12-04T12:00:00Z')`
      )
      .run();
    await db
      .prepare(
        `INSERT INTO steward_reviews (target_kind, target_id, reviewer_id, reviewer_name, note, reviewed_at)
         VALUES ('revision', '1', 'steward@archive.example', 'Steward', 'Verified', '2026-12-04T12:01:00Z')`
      )
      .run();

    const readStore = new D1EntityReadStore(db);
    const revisions = await readStore.listRevisions({ limit: 10 });
    expect(revisions.items).toHaveLength(1);
    expect(revisions.items[0]?.review?.reviewer_id).toBe('steward@archive.example');
    expect(revisions.items[0]?.change_kind).toBe('addition');
    expect(revisions.items[0]?.include_in_digest).toBe(true);

    // 3. runD1PluginMigrations succeeds against canonical plugin_migrations schema
    const clock = new FixedClock('2026-12-04T12:02:00Z');
    const migResult = await runD1PluginMigrations(
      db,
      [
        {
          id: 'test-bootstrap-plugin',
          databaseNamespace: 'bootcheck',
          migrations: [
            {
              version: 1,
              id: '0001_init',
              description: 'Create bootcheck items table',
              sql: 'CREATE TABLE IF NOT EXISTS plugin_bootcheck_items (id TEXT PRIMARY KEY);',
            },
          ],
        },
      ],
      clock
    );
    expect(migResult.applied).toHaveLength(1);
    expect(migResult.applied[0]?.plugin_id).toBe('test-bootstrap-plugin');
  });

  it('heals 0.95.x-0.97.x site_update_checkpoints tables missing worker_version_id and adds 0010-0011 tables', async () => {
    const legacyDb = (await mf.getD1Database('LEGACY_0009_DB')) as unknown as D1Database;
    await legacyDb
      .prepare(
        `CREATE TABLE site_update_checkpoints (
          checkpoint_id TEXT PRIMARY KEY,
          created_at TEXT NOT NULL,
          created_by TEXT NOT NULL,
          from_version TEXT NOT NULL,
          target_version TEXT NOT NULL,
          head_revision_id INTEGER NOT NULL,
          entity_count INTEGER NOT NULL,
          schema_migration_level TEXT,
          backup_ref TEXT NOT NULL,
          d1_bookmark TEXT,
          note TEXT
        )`
      )
      .run();

    const healed = await ensureSiteUpdateCheckpointsWorkerVersionColumn(legacyDb);
    expect(healed).toBe(true);
    const cols = await legacyDb.prepare('PRAGMA table_info(site_update_checkpoints)').all<{ name: string }>();
    expect(cols.results.some((c) => c.name === 'worker_version_id')).toBe(true);

    const boot = await ensureD1SchemaBootstrapped(legacyDb);
    expect(boot.bootstrapped).toBe(true);
    expect(await probeD1SchemaMigrationLevel(legacyDb)).toBe('0012_magic_link_next_path.sql');
  });

  it('heals pre-0011 revisions table missing change_kind and include_in_digest columns idempotently', async () => {
    const legacyDb = (await mf.getD1Database('LEGACY_0010_DB')) as unknown as D1Database;
    await legacyDb
      .prepare(
        `CREATE TABLE revisions (
          revision_id INTEGER PRIMARY KEY AUTOINCREMENT,
          batch_id TEXT,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          parent_revision_id INTEGER,
          action TEXT NOT NULL,
          reverted_revision_id INTEGER,
          author_id TEXT NOT NULL,
          author_name TEXT NOT NULL,
          author_type TEXT NOT NULL,
          summary TEXT NOT NULL,
          has_primary_source INTEGER NOT NULL,
          before_json TEXT,
          after_json TEXT,
          created_at TEXT NOT NULL
        )`
      )
      .run();

    const boot = await ensureD1SchemaBootstrapped(legacyDb);
    expect(boot.bootstrapped).toBe(true);
    expect(await probeD1SchemaMigrationLevel(legacyDb)).toBe('0012_magic_link_next_path.sql');

    const cols = await legacyDb.prepare('PRAGMA table_info(revisions)').all<{ name: string }>();
    expect(cols.results.some((c) => c.name === 'change_kind')).toBe(true);
    expect(cols.results.some((c) => c.name === 'include_in_digest')).toBe(true);

    // Calling ensureRevisionsChangesetColumns again is an idempotent no-op
    expect(await ensureRevisionsChangesetColumns(legacyDb)).toBe(true);
  });

  it('handles D1 adapters returning null from sqlite_master COUNT(*) query', async () => {
    let executed = 0;
    const nullFirstStubDb = {
      prepare() {
        return {
          async first() {
            return null;
          },
          async all() {
            return { results: [] };
          },
          async run() {
            executed += 1;
            return { success: true, meta: { duration: 0, changes: 1, last_row_id: 0 } };
          },
        };
      },
    } as unknown as D1Database;

    const result = await ensureD1SchemaBootstrapped(nullFirstStubDb);
    expect(result).toEqual({
      bootstrapped: true,
      statementsExecuted: CORE_BOOTSTRAP_STATEMENTS.length,
    });
    expect(executed).toBe(CORE_BOOTSTRAP_STATEMENTS.length);
  });

  it('heals pre-0012 magic_links table missing next_path on fast-path and round-trips next_path via D1AccessAndTalkStore', async () => {
    const legacyDb = (await mf.getD1Database('LEGACY_0011_DB')) as unknown as D1Database;
    // Provision 0011 state: all 4 fast-path tables present, revisions has 0011 columns, magic_links lacks next_path.
    for (const sql of CORE_BOOTSTRAP_STATEMENTS) {
      if (sql.includes('CREATE TABLE IF NOT EXISTS magic_links')) {
        await legacyDb
          .prepare(
            `CREATE TABLE IF NOT EXISTS magic_links (
              token_hash TEXT PRIMARY KEY,
              email TEXT NOT NULL,
              invite_token TEXT,
              expires_at TEXT NOT NULL,
              used_at TEXT
            )`
          )
          .run();
      } else {
        await legacyDb.prepare(sql).run();
      }
    }

    expect(await probeD1SchemaMigrationLevel(legacyDb)).toBe('0011_revision_batches.sql');

    // Fast-path bootstrap still heals magic_links.next_path idempotently.
    const fastBoot = await ensureD1SchemaBootstrapped(legacyDb);
    expect(fastBoot.bootstrapped).toBe(false);
    expect(await probeD1SchemaMigrationLevel(legacyDb)).toBe('0012_magic_link_next_path.sql');
    expect(await ensureMagicLinksNextPathColumn(legacyDb)).toBe(true);

    const store = new D1AccessAndTalkStore(legacyDb);
    const tokenHash = asSha256Hex('a'.repeat(64));
    await store.insertMagicLink({
      token_hash: tokenHash,
      email: 'Relative@Example.Test',
      invite_token: null,
      next_path: '/person/arthur-pendleton',
      expires_at: '2026-12-06T00:00:00.000Z',
      used_at: null,
    });

    const loaded = await store.getMagicLink(tokenHash);
    expect(loaded?.next_path).toBe('/person/arthur-pendleton');

    const consumed = await store.consumeMagicLink(tokenHash, '2026-12-05T12:00:00.000Z');
    expect(consumed?.next_path).toBe('/person/arthur-pendleton');
    expect(consumed?.used_at).toBe('2026-12-05T12:00:00.000Z');
  });

  it('falls back cleanly on pre-0012 magic_links table without next_path during rolling deploy', async () => {
    const legacyDb = (await mf.getD1Database('LEGACY_MAGIC_FALLBACK_DB')) as unknown as D1Database;
    await legacyDb
      .prepare(
        `CREATE TABLE magic_links (
          token_hash TEXT PRIMARY KEY,
          email TEXT NOT NULL,
          invite_token TEXT,
          expires_at TEXT NOT NULL,
          used_at TEXT
        )`
      )
      .run();

    const store = new D1AccessAndTalkStore(legacyDb);
    const tokenHash = asSha256Hex('b'.repeat(64));
    await store.insertMagicLink({
      token_hash: tokenHash,
      email: 'legacy@example.test',
      invite_token: null,
      next_path: '/changes',
      expires_at: '2026-12-06T00:00:00.000Z',
      used_at: null,
    });

    const loaded = await store.getMagicLink(tokenHash);
    expect(loaded?.email).toBe('legacy@example.test');
    expect(loaded?.next_path).toBeNull();

    const consumed = await store.consumeMagicLink(tokenHash, '2026-12-05T12:00:00.000Z');
    expect(consumed?.email).toBe('legacy@example.test');
    expect(consumed?.next_path).toBeNull();
  });

  it('heals pre-0014 databases missing idx_revisions_type_rev_entity on fast-path boot idempotently', async () => {
    const legacyDb = (await mf.getD1Database('LEGACY_0013_DB')) as unknown as D1Database;
    for (const sql of CORE_BOOTSTRAP_STATEMENTS) {
      if (!sql.includes('idx_revisions_type_rev_entity')) {
        await legacyDb.prepare(sql).run();
      }
    }

    const beforeIdx = await legacyDb
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_revisions_type_rev_entity'"
      )
      .first<{ name: string }>();
    expect(beforeIdx).toBeNull();

    const fastBoot = await ensureD1SchemaBootstrapped(legacyDb);
    expect(fastBoot.bootstrapped).toBe(false);
    expect(fastBoot.statementsExecuted).toBe(0);

    const afterIdx = await legacyDb
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_revisions_type_rev_entity'"
      )
      .first<{ name: string }>();
    expect(afterIdx?.name).toBe('idx_revisions_type_rev_entity');

    // Second call hits the WeakSet cache as an idempotent no-op
    expect(await ensureRevisionsTypeRevEntityIndex(legacyDb)).toBe(true);
  });

  it('heals pre-0015 databases missing media_url_references tables on fast-path boot and leaves backfill_complete = 0 when revisions already exist', async () => {
    const legacyDb = (await mf.getD1Database('LEGACY_0014_DB')) as unknown as D1Database;
    for (const sql of CORE_BOOTSTRAP_STATEMENTS) {
      if (!sql.includes('media_url_references')) {
        await legacyDb.prepare(sql).run();
      }
    }
    await legacyDb
      .prepare(
        `INSERT INTO revisions (
          entity_type, entity_id, parent_revision_id, action, author_id, author_name,
          author_type, summary, has_primary_source, change_kind, include_in_digest,
          before_json, after_json, created_at
        ) VALUES ('person', 'per_legacy', NULL, 'create', 'steward@archive.example', 'Steward', 'human', 'Existing person', 1, 'addition', 1, NULL, '{}', '2026-12-04T12:00:00Z')`
      )
      .run();

    const fastBoot = await ensureD1SchemaBootstrapped(legacyDb);
    expect(fastBoot.bootstrapped).toBe(false);

    const meta = await legacyDb
      .prepare(
        'SELECT id, backfilled_revision_id, backfill_complete FROM media_url_references_meta WHERE id = 1'
      )
      .first<{ id: number; backfilled_revision_id: number; backfill_complete: number }>();
    expect(meta).toEqual({
      id: 1,
      backfilled_revision_id: 0,
      backfill_complete: 0,
    });
    expect(await ensureMediaUrlReferencesSchema(legacyDb)).toBe(true);
  });

  it('heals pre-0018 databases missing portrait_media_links tables on fast-path boot and leaves backfill_complete = 0 when active media already exist', async () => {
    const legacyDb = (await mf.getD1Database('LEGACY_0017_DB')) as unknown as D1Database;
    for (const sql of CORE_BOOTSTRAP_STATEMENTS) {
      if (!sql.includes('portrait_media_links')) {
        await legacyDb.prepare(sql).run();
      }
    }
    await legacyDb
      .prepare(
        `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at)
         VALUES ('media', 'med_existing', NULL, '{"id":"med_existing","kind":"portrait","person_id":"per_1","file":"/media/p.jpg","caption":"Portrait"}', 1, 1, NULL, '2026-12-04T12:00:00Z')`
      )
      .run();

    const fastBoot = await ensureD1SchemaBootstrapped(legacyDb);
    expect(fastBoot.bootstrapped).toBe(false);

    const meta = await legacyDb
      .prepare(
        'SELECT id, backfilled_revision_id, backfill_complete FROM portrait_media_links_meta WHERE id = 1'
      )
      .first<{ id: number; backfilled_revision_id: number; backfill_complete: number }>();
    expect(meta).toEqual({
      id: 1,
      backfilled_revision_id: 0,
      backfill_complete: 0,
    });
    expect(await ensurePortraitMediaLinksSchema(legacyDb)).toBe(true);
  });

  it('heals pre-0019 databases missing entity_cursor columns on meta tables idempotently', async () => {
    const legacyDb = (await mf.getD1Database('LEGACY_0018_DB')) as unknown as D1Database;
    for (const sql of CORE_BOOTSTRAP_STATEMENTS) {
      if (sql.includes('CREATE TABLE IF NOT EXISTS media_url_references_meta')) {
        await legacyDb
          .prepare(
            `CREATE TABLE IF NOT EXISTS media_url_references_meta (
              id INTEGER PRIMARY KEY CHECK (id = 1),
              backfilled_revision_id INTEGER NOT NULL DEFAULT 0,
              backfill_complete INTEGER NOT NULL DEFAULT 0 CHECK (backfill_complete IN (0, 1)),
              updated_at TEXT NOT NULL
            )`
          )
          .run();
      } else if (sql.includes('CREATE TABLE IF NOT EXISTS portrait_media_links_meta')) {
        await legacyDb
          .prepare(
            `CREATE TABLE IF NOT EXISTS portrait_media_links_meta (
              id INTEGER PRIMARY KEY CHECK (id = 1),
              backfilled_revision_id INTEGER NOT NULL DEFAULT 0,
              backfill_complete INTEGER NOT NULL DEFAULT 0 CHECK (backfill_complete IN (0, 1)),
              updated_at TEXT NOT NULL
            )`
          )
          .run();
      } else {
        await legacyDb.prepare(sql).run();
      }
    }

    await legacyDb
      .prepare(
        `INSERT INTO media_url_references_meta (id, backfilled_revision_id, backfill_complete, updated_at)
         VALUES (1, 120, 0, '2026-12-04T12:00:00Z')`
      )
      .run();
    await legacyDb
      .prepare(
        `INSERT INTO portrait_media_links_meta (id, backfilled_revision_id, backfill_complete, updated_at)
         VALUES (1, 120, 0, '2026-12-04T12:00:00Z')`
      )
      .run();

    const fastBoot = await ensureD1SchemaBootstrapped(legacyDb);
    expect(fastBoot.bootstrapped).toBe(false);

    const mediaMetaCols = await legacyDb
      .prepare('PRAGMA table_info(media_url_references_meta)')
      .all<{ name: string }>();
    expect(mediaMetaCols.results.map((c) => c.name)).toContain('entity_cursor_type');
    expect(mediaMetaCols.results.map((c) => c.name)).toContain('entity_cursor_id');

    const portraitMetaCols = await legacyDb
      .prepare('PRAGMA table_info(portrait_media_links_meta)')
      .all<{ name: string }>();
    expect(portraitMetaCols.results.map((c) => c.name)).toContain('entity_cursor_id');

    const mediaMeta = await legacyDb
      .prepare(
        'SELECT backfilled_revision_id, backfill_complete, entity_cursor_type, entity_cursor_id FROM media_url_references_meta WHERE id = 1'
      )
      .first<{
        backfilled_revision_id: number;
        backfill_complete: number;
        entity_cursor_type: string | null;
        entity_cursor_id: string | null;
      }>();
    expect(mediaMeta).toEqual({
      backfilled_revision_id: 120,
      backfill_complete: 0,
      entity_cursor_type: null,
      entity_cursor_id: null,
    });

    const portraitMeta = await legacyDb
      .prepare(
        'SELECT backfilled_revision_id, backfill_complete, entity_cursor_id FROM portrait_media_links_meta WHERE id = 1'
      )
      .first<{
        backfilled_revision_id: number;
        backfill_complete: number;
        entity_cursor_id: string | null;
      }>();
    expect(portraitMeta).toEqual({
      backfilled_revision_id: 120,
      backfill_complete: 0,
      entity_cursor_id: null,
    });

    expect(await ensureMediaUrlReferencesSchema(legacyDb)).toBe(true);
    expect(await ensurePortraitMediaLinksSchema(legacyDb)).toBe(true);
  });
});
