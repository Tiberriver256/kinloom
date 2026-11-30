import { Miniflare } from 'miniflare';
import { afterAll, describe, expect, it } from 'vitest';
import type { D1Database } from '../../types.js';
import { CORE_BOOTSTRAP_STATEMENTS, ensureD1SchemaBootstrapped } from './autoBootstrap.js';
import { ensureSiteUpdateCheckpointsWorkerVersionColumn } from './runtimeConfigStore.js';
import { probeD1SchemaMigrationLevel } from './schemaProbe.js';

describe('ensureD1SchemaBootstrapped (Miniflare D1)', () => {
  const mf = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response("ok"); } };',
    d1Databases: { FRESH_DB: 'test-auto-bootstrap-db', LEGACY_0009_DB: 'test-auto-bootstrap-legacy-0009' },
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
