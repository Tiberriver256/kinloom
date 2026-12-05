import { FixedClock } from '@kinloom/server';
import { Miniflare } from 'miniflare';
import { afterAll, describe, expect, it } from 'vitest';
import type { D1Database } from '../../types.js';
import { runD1PluginMigrations } from '../d1PluginDatabase.js';
import { D1UserOnboardingStore } from '../d1UserOnboardingStore.js';
import { CORE_BOOTSTRAP_STATEMENTS, ensureD1SchemaBootstrapped } from './autoBootstrap.js';
import { D1EntityReadStore } from './entityReadStore.js';
import { ensureSiteUpdateCheckpointsWorkerVersionColumn } from './runtimeConfigStore.js';
import { probeD1SchemaMigrationLevel } from './schemaProbe.js';

describe('ensureD1SchemaBootstrapped (Miniflare D1)', () => {
  const mf = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response("ok"); } };',
    d1Databases: {
      FRESH_DB: 'test-auto-bootstrap-db',
      LEGACY_0009_DB: 'test-auto-bootstrap-legacy-0009',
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
    expect(await probeD1SchemaMigrationLevel(db)).toBe('0010_site_update_runtime.sql');

    // Second call fast-paths with 0 statements executed
    const second = await ensureD1SchemaBootstrapped(db);
    expect(second.bootstrapped).toBe(false);
    expect(second.statementsExecuted).toBe(0);
  });

  it('matches canonical 0001-0010 schemas so D1UserOnboardingStore, D1EntityReadStore.listRevisions, and runD1PluginMigrations succeed', async () => {
    const db = (await mf.getD1Database('PARITY_DB')) as unknown as D1Database;
    const boot = await ensureD1SchemaBootstrapped(db);
    expect(boot.bootstrapped).toBe(true);

    // Verify previously missing tables and 0001 indexes exist
    const objectsRes = await db
      .prepare("SELECT type, name FROM sqlite_master WHERE type IN ('table', 'index')")
      .all<{ type: string; name: string }>();
    const tableNames = new Set(objectsRes.results.filter((r) => r.type === 'table').map((r) => r.name));
    const indexNames = new Set(objectsRes.results.filter((r) => r.type === 'index').map((r) => r.name));

    expect(tableNames.has('pronunciation_lexicon')).toBe(true);
    expect(tableNames.has('page_visit_daily')).toBe(true);
    expect(tableNames.has('observability_cache_daily')).toBe(true);
    expect(tableNames.has('watchlists')).toBe(true);
    expect(indexNames.has('idx_entities_active_slug')).toBe(true);
    expect(indexNames.has('idx_revisions_entity_history')).toBe(true);
    expect(indexNames.has('idx_kinship_active_edge')).toBe(true);
    expect(indexNames.has('idx_agent_tokens_hash')).toBe(true);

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
          author_type, summary, has_primary_source, before_json, after_json, created_at
        ) VALUES ('person', 'per_1', NULL, 'create', 'steward@archive.example', 'Steward', 'human', 'Seed person', 1, NULL, '{}', '2026-12-04T12:00:00Z')`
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

  it('heals 0.95.x-0.97.x site_update_checkpoints tables missing worker_version_id and adds site_runtime_config', async () => {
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
    expect(await probeD1SchemaMigrationLevel(legacyDb)).toBe('0010_site_update_runtime.sql');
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
});
