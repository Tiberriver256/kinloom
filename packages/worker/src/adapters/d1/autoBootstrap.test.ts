import { asRevisionId, asSha256Hex } from '@kinloom/core';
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
  ensureDiscussionsAndViewerRoleSchema,
  ensureMagicLinksNextPathColumn,
  ensureMediaUrlReferencesSchema,
  ensurePortraitMediaLinksSchema,
  ensureRevisionsChangeKindIndex,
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
      LEGACY_0020_DB: 'test-auto-bootstrap-legacy-0020',
      LEGACY_0021_DB: 'test-auto-bootstrap-legacy-0021',
      CONCURRENT_0022_DB: 'test-auto-bootstrap-concurrent-0022',
      CHANGE_KIND_BENCH_DB: 'test-auto-bootstrap-change-kind-bench',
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
    expect(indexNames.has('idx_revisions_change_kind_recent')).toBe(true);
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

    const changeKindIdx = await legacyDb
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_revisions_change_kind_recent'"
      )
      .first<{ name: string }>();
    expect(changeKindIdx?.name).toBe('idx_revisions_change_kind_recent');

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

  it('heals pre-0021 databases missing idx_revisions_change_kind_recent on fast-path boot idempotently', async () => {
    const legacyDb = (await mf.getD1Database('LEGACY_0020_DB')) as unknown as D1Database;
    for (const sql of CORE_BOOTSTRAP_STATEMENTS) {
      if (!sql.includes('idx_revisions_change_kind_recent')) {
        await legacyDb.prepare(sql).run();
      }
    }

    const beforeIdx = await legacyDb
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_revisions_change_kind_recent'"
      )
      .first<{ name: string }>();
    expect(beforeIdx).toBeNull();

    const fastBoot = await ensureD1SchemaBootstrapped(legacyDb);
    expect(fastBoot.bootstrapped).toBe(false);
    expect(fastBoot.statementsExecuted).toBe(0);

    const afterIdx = await legacyDb
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_revisions_change_kind_recent'"
      )
      .first<{ name: string }>();
    expect(afterIdx?.name).toBe('idx_revisions_change_kind_recent');

    // Second call hits the WeakSet cache as an idempotent no-op
    expect(await ensureRevisionsChangeKindIndex(legacyDb)).toBe(true);
  });

  it('uses idx_revisions_change_kind_recent without temp sort and bounds rows_read for rare change_kind queries', async () => {
    const db = (await mf.getD1Database('CHANGE_KIND_BENCH_DB')) as unknown as D1Database;
    const boot = await ensureD1SchemaBootstrapped(db);
    expect(boot.bootstrapped).toBe(true);

    // Seed 600 revisions: 500 common 'chore', 95 legacy NULL change_kind, and 5 rare 'story' rows
    const insertSql = `INSERT INTO revisions (
      entity_type, entity_id, parent_revision_id, action, author_id, author_name,
      author_type, summary, has_primary_source, change_kind, include_in_digest,
      before_json, after_json, created_at
    ) VALUES ('person', ?, NULL, 'create', 'steward@archive.example', 'Steward', 'human', ?, 1, ?, 1, NULL, '{}', '2026-12-04T12:00:00Z')`;

    const rarePositions = new Set([10, 150, 300, 450, 590]);
    const batchSize = 100;
    for (let start = 1; start <= 600; start += batchSize) {
      const stmts = [];
      for (let i = start; i < start + batchSize; i += 1) {
        const changeKind = rarePositions.has(i) ? 'story' : i <= 95 ? null : 'chore';
        stmts.push(db.prepare(insertSql).bind(`per_${i}`, `Seed revision ${i}`, changeKind));
      }
      await db.batch(stmts);
    }

    const baseQuerySql = `SELECT revision_id, entity_type, entity_id, change_kind, summary
      FROM revisions
      WHERE change_kind = ? AND change_kind IS NOT NULL
      ORDER BY revision_id DESC
      LIMIT ?`;
    const cursorQuerySql = `SELECT r.revision_id, r.entity_type, r.entity_id, r.change_kind, r.summary
      FROM revisions AS r
      LEFT JOIN steward_reviews AS sr_rev
        ON sr_rev.target_kind = 'revision' AND sr_rev.target_id = CAST(r.revision_id AS TEXT)
      LEFT JOIN steward_reviews AS sr_batch
        ON sr_batch.target_kind = 'batch' AND sr_batch.target_id = r.batch_id
      WHERE change_kind = ? AND change_kind IS NOT NULL AND revision_id < ?
      ORDER BY revision_id DESC
      LIMIT ?`;

    const indexedPlanRes = await db
      .prepare(`EXPLAIN QUERY PLAN ${baseQuerySql}`)
      .bind('story', 3)
      .all<{ detail: string }>();
    const indexedPlan = indexedPlanRes.results.map((r) => r.detail).join(' | ');
    expect(indexedPlan).toContain('SEARCH revisions USING INDEX idx_revisions_change_kind_recent');
    expect(indexedPlan).not.toContain('TEMP B-TREE');

    const cursorPlanRes = await db
      .prepare(`EXPLAIN QUERY PLAN ${cursorQuerySql}`)
      .bind('story', 590, 3)
      .all<{ detail: string }>();
    const cursorPlan = cursorPlanRes.results.map((r) => r.detail).join(' | ');
    expect(cursorPlan).toContain('SEARCH r USING INDEX idx_revisions_change_kind_recent');
    expect(cursorPlan).not.toContain('TEMP B-TREE');

    // Verify D1EntityReadStore.listRevisions returns exact descending results and cursor pagination
    const readStore = new D1EntityReadStore(db);
    const page1 = await readStore.listRevisions({ change_kind: 'story', limit: 2 });
    expect(page1.items.map((r) => r.revision_id)).toEqual([asRevisionId(590), asRevisionId(450)]);
    expect(page1.next_cursor).toBe(asRevisionId(450));
    if (page1.next_cursor === null) {
      throw new Error('Expected non-null next_cursor on page 1');
    }

    const page2 = await readStore.listRevisions({
      change_kind: 'story',
      limit: 2,
      cursor: page1.next_cursor,
    });
    expect(page2.items.map((r) => r.revision_id)).toEqual([asRevisionId(300), asRevisionId(150)]);
    expect(page2.next_cursor).toBe(asRevisionId(150));
    if (page2.next_cursor === null) {
      throw new Error('Expected non-null next_cursor on page 2');
    }

    const page3 = await readStore.listRevisions({
      change_kind: 'story',
      limit: 2,
      cursor: page2.next_cursor,
    });
    expect(page3.items.map((r) => r.revision_id)).toEqual([asRevisionId(10)]);
    expect(page3.next_cursor).toBeNull();

    // Measure indexed rows_read and runtime vs unindexed table scan (regression guard if index is removed)
    const indexedStart = performance.now();
    const indexedRes = await db.prepare(baseQuerySql).bind('story', 3).all<{ revision_id: number }>();
    const indexedMs = performance.now() - indexedStart;
    const indexedRowsRead = indexedRes.meta.rows_read ?? 0;

    expect(indexedRes.results.map((r) => r.revision_id)).toEqual([590, 450, 300]);
    expect(indexedRowsRead).toBeGreaterThan(0);
    expect(indexedRowsRead).toBeLessThanOrEqual(20);
    expect(indexedMs).toBeGreaterThanOrEqual(0);

    await db.prepare('DROP INDEX idx_revisions_change_kind_recent').run();

    const unindexedPlanRes = await db
      .prepare(`EXPLAIN QUERY PLAN ${baseQuerySql}`)
      .bind('story', 3)
      .all<{ detail: string }>();
    const unindexedPlan = unindexedPlanRes.results.map((r) => r.detail).join(' | ');
    expect(unindexedPlan).toContain('SCAN revisions');
    expect(unindexedPlan).not.toContain('idx_revisions_change_kind_recent');

    const unindexedStart = performance.now();
    const unindexedRes = await db.prepare(baseQuerySql).bind('story', 3).all<{ revision_id: number }>();
    const unindexedMs = performance.now() - unindexedStart;
    const unindexedRowsRead = unindexedRes.meta.rows_read ?? 0;

    expect(unindexedRes.results.map((r) => r.revision_id)).toEqual([590, 450, 300]);
    expect(unindexedRowsRead).toBeGreaterThanOrEqual(300);
    expect(indexedRowsRead).toBeLessThan(unindexedRowsRead / 10);
    expect(unindexedMs).toBeGreaterThanOrEqual(0);
  });

  it('upgrades a pre-0022 database idempotently and handles missing 0022 columns in setUserDiscussionEmailPreferences', async () => {
    const db = (await mf.getD1Database('LEGACY_0021_DB')) as unknown as D1Database;

    // Seed a pre-0022 (0017-era) users table with viewer role + research_email_opt_out, but no 0022 columns/tables
    await db
      .prepare(`CREATE TABLE users (
        email TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
        added_by TEXT NOT NULL,
        added_at TEXT NOT NULL,
        last_login_at TEXT,
        calendar_token_nonce INTEGER NOT NULL DEFAULT 1,
        podcast_token_nonce INTEGER NOT NULL DEFAULT 1,
        research_email_opt_out INTEGER NOT NULL DEFAULT 0 CHECK (research_email_opt_out IN (0, 1))
      )`)
      .run();
    await db
      .prepare(
        `INSERT INTO users (email, display_name, role, added_by, added_at)
         VALUES ('editor@example.com', 'Editor', 'editor', 'admin@example.com', '2026-01-01T00:00:00.000Z')`
      )
      .run();

    // Before 0022 upgrade, setUserDiscussionEmailPreferences degrades gracefully on missing columns
    const store = new D1AccessAndTalkStore(db);
    expect(
      await store.setUserDiscussionEmailPreferences('editor@example.com', {
        discussion_reply_email_opt_out: true,
      })
    ).toBe(false);
    expect(
      await store.setUserDiscussionEmailPreferences('editor@example.com', {
        research_email_opt_out: true,
        discussion_reply_email_opt_out: true,
      })
    ).toBe(true);
    expect((await store.getUser('editor@example.com'))?.research_email_opt_out).toBe(true);

    // Upgrade via ensureDiscussionsAndViewerRoleSchema
    expect(await ensureDiscussionsAndViewerRoleSchema(db)).toBe(true);

    const colsRes = await db.prepare('PRAGMA table_info(users)').all<{ name: string }>();
    const colNames = new Set(colsRes.results.map((c) => c.name));
    expect(colNames.has('discussion_reply_email_opt_out')).toBe(true);
    expect(colNames.has('research_request_alert_opt_out')).toBe(true);

    const objectsRes = await db
      .prepare("SELECT type, name FROM sqlite_master WHERE type IN ('table', 'index')")
      .all<{ type: string; name: string }>();
    const names = new Set(objectsRes.results.map((r) => r.name));
    expect(names.has('discussion_notification_cooldowns')).toBe(true);
    expect(names.has('idx_discussion_threads_updated_at')).toBe(true);

    // After upgrade, all three preference columns update cleanly
    expect(
      await store.setUserDiscussionEmailPreferences('editor@example.com', {
        discussion_reply_email_opt_out: true,
        research_request_alert_opt_out: true,
      })
    ).toBe(true);
    const updated = await store.getUser('editor@example.com');
    expect(updated?.discussion_reply_email_opt_out).toBe(true);
    expect(updated?.research_request_alert_opt_out).toBe(true);
  });

  it('survives concurrent ensureDiscussionsAndViewerRoleSchema calls racing on a pre-0022 database', async () => {
    const db = (await mf.getD1Database('CONCURRENT_0022_DB')) as unknown as D1Database;
    await db
      .prepare(`CREATE TABLE users (
        email TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
        added_by TEXT NOT NULL,
        added_at TEXT NOT NULL,
        last_login_at TEXT,
        calendar_token_nonce INTEGER NOT NULL DEFAULT 1,
        podcast_token_nonce INTEGER NOT NULL DEFAULT 1,
        research_email_opt_out INTEGER NOT NULL DEFAULT 0 CHECK (research_email_opt_out IN (0, 1))
      )`)
      .run();

    // Two concurrent cold-start calls racing on the same pre-0022 database must both return true
    const [r1, r2] = await Promise.all([
      ensureDiscussionsAndViewerRoleSchema(db),
      ensureDiscussionsAndViewerRoleSchema(db),
    ]);
    expect(r1).toBe(true);
    expect(r2).toBe(true);

    const objectsRes = await db
      .prepare("SELECT type, name FROM sqlite_master WHERE type IN ('table', 'index')")
      .all<{ type: string; name: string }>();
    const names = new Set(objectsRes.results.map((r) => r.name));
    expect(names.has('discussion_notification_cooldowns')).toBe(true);
    expect(names.has('idx_discussion_threads_updated_at')).toBe(true);
  });
});
