import { describe, expect, it, vi } from 'vitest';
import type { D1Database, D1PreparedStatement } from '../types.js';
import {
  createD1PluginMigrationExecutor,
  createD1RecipesRepository,
  createLazyD1PluginMigrator,
  D1PluginDatabaseFactory,
  type D1PluginDatabasePort,
  runD1PluginMigrations,
} from './d1PluginDatabase.js';
import { D1PluginSettingsStore } from './d1PluginSettingsStore.js';

function makeMockD1(handlers: {
  first?: (sql: string, args: unknown[]) => unknown;
  all?: (sql: string, args: unknown[]) => { results: unknown[] };
  run?: (sql: string, args: unknown[]) => { meta: { changes?: number; last_row_id?: number } };
  batch?: (
    stmts: Array<{ sql: string; args: unknown[] }>
  ) => Array<{ meta: { changes?: number; last_row_id?: number } }>;
}): D1Database {
  const prepare = (sql: string): D1PreparedStatement => {
    let args: unknown[] = [];
    const stmt = {
      _sql: sql,
      _args: args,
      bind: (...a: unknown[]) => {
        args = a;
        stmt._args = a;
        return stmt;
      },
      first: async () => (handlers.first ? handlers.first(sql, args) : null),
      all: async () => (handlers.all ? handlers.all(sql, args) : { results: [] }),
      run: async () => (handlers.run ? handlers.run(sql, args) : { meta: { changes: 0 } }),
    };
    return stmt as unknown as D1PreparedStatement;
  };
  return {
    prepare,
    batch: async (stmts: readonly D1PreparedStatement[]) => {
      const unpacked = stmts.map((s) => {
        const anyS = s as unknown as { _sql: string; _args: unknown[] };
        return { sql: anyS._sql, args: anyS._args };
      });
      return handlers.batch ? handlers.batch(unpacked) : unpacked.map(() => ({ meta: { changes: 1 } }));
    },
  } as unknown as D1Database;
}

describe('D1PluginSettingsStore behavioral branch coverage', () => {
  it('reads settings and secrets, handles malformed JSON and missing-table fallback, and saves mutations', async () => {
    const db = makeMockD1({
      first: (sql, args) => {
        if (sql.includes('plugin_settings')) {
          if (args[0] === 'bad-json') {
            return {
              plugin_id: 'bad-json',
              values_json: '{broken',
              updated_by: 'u1',
              updated_at: '2026-01-01T00:00:00Z',
            };
          }
          if (args[0] === 'array-json') {
            return {
              plugin_id: 'array-json',
              values_json: '[1,2]',
              updated_by: 'u1',
              updated_at: '2026-01-01T00:00:00Z',
            };
          }
          if (args[0] === 'invalid-row') {
            return { plugin_id: 123 };
          }
          return {
            plugin_id: 'p1',
            values_json: JSON.stringify({ enabled: true, bad: { nested: 1 } }),
            updated_by: 'u1',
            updated_at: '2026-01-01T00:00:00Z',
          };
        }
        return args[1] === 'api_key' ? { secret_value: 'secret-123' } : null;
      },
      all: () => ({
        results: [
          { field_key: 'api_key', updated_at: '2026-01-01T00:00:00Z' },
          { field_key: 'no_ts', updated_at: null },
          { field_key: '' },
        ],
      }),
    });

    const store = new D1PluginSettingsStore(db);
    expect((await store.getSettings('p1'))?.values).toEqual({ enabled: true });
    expect((await store.getSettings('bad-json'))?.values).toEqual({});
    expect((await store.getSettings('array-json'))?.values).toEqual({});
    expect(await store.getSettings('invalid-row')).toBeNull();
    expect(await store.getSecretValue('p1', 'api_key')).toBe('secret-123');
    expect(await store.getSecretValue('p1', 'missing')).toBeNull();

    const saved = await store.savePluginSettings({
      pluginId: 'p1',
      values: { enabled: true },
      secretMutations: [
        { key: 'api_key', action: 'set', value: 'new-val' },
        { key: 'old_key', action: 'clear' },
      ],
      updatedBy: 'u1',
      updatedAt: '2026-01-02T00:00:00Z',
    });
    expect(saved.secretMetadata['api_key']?.configured).toBe(true);
    expect(saved.secretMetadata['no_ts']?.updated_at).toBeNull();

    const missingTableDb = makeMockD1({
      first: () => {
        throw new Error('D1', { cause: new Error('no such table: plugin_settings') });
      },
      all: () => {
        throw 'no such table: plugin_setting_secrets';
      },
    });
    const missingStore = new D1PluginSettingsStore(missingTableDb);
    expect(await missingStore.getSettings('p1')).toBeNull();
    expect(await missingStore.getSecretMetadata('p1')).toEqual({});
    expect(await missingStore.getSecretValue('p1', 'k')).toBeNull();

    const errorDb = makeMockD1({
      first: () => {
        throw new Error('SQLITE_BUSY');
      },
      all: () => {
        throw new Error('SQLITE_BUSY');
      },
    });
    const errorStore = new D1PluginSettingsStore(errorDb);
    await expect(errorStore.getSettings('p1')).rejects.toThrow(/SQLITE_BUSY/);
    await expect(errorStore.getSecretMetadata('p1')).rejects.toThrow(/SQLITE_BUSY/);
    await expect(errorStore.getSecretValue('p1', 'k')).rejects.toThrow(/SQLITE_BUSY/);
  });
});

describe('D1PluginDatabasePort and migrations behavioral branch coverage', () => {
  it('executes query, first, run, batch (empty, non-empty, and transient SQLITE_BUSY recovery), and migration executor', async () => {
    let transientBatchFails = 0;
    const db = makeMockD1({
      all: (sql) => {
        if (sql.includes('plugin_migrations')) {
          return { results: [] };
        }
        return { results: [{ id: '1' }] };
      },
      first: (_sql, args) => (args.length > 0 ? { id: String(args[0]) } : null),
      run: () => ({ meta: { changes: 2, last_row_id: 7 } }),
      batch: (stmts) => {
        if (transientBatchFails < 1) {
          transientBatchFails += 1;
          throw new Error('D1_ERROR: SQLITE_BUSY: database is locked');
        }
        return stmts.map(() => ({ meta: { changes: 1, last_row_id: 9 } }));
      },
    });

    const factory = new D1PluginDatabaseFactory(db);
    const port = factory.forPlugin('demo', 'demo') as D1PluginDatabasePort;
    expect(await port.query('SELECT id FROM plugin_demo_items', [], (r) => String(r['id']))).toEqual(['1']);
    expect(
      await port.first('SELECT id FROM plugin_demo_items WHERE id = ?', ['42'], (r) => String(r['id']))
    ).toBe('42');
    expect(await port.first('SELECT id FROM plugin_demo_items', [], (r) => String(r['id']))).toBeNull();

    const runRes = await port.run('DELETE FROM plugin_demo_items');
    expect(runRes).toEqual({ changes: 2, lastRowId: 7 });

    expect(await port.batch([])).toEqual([]);
    const batchRes = await port.batch([
      { sql: 'INSERT INTO plugin_demo_items (id) VALUES (?)', params: ['1'] },
      { sql: 'DELETE FROM plugin_demo_items' },
    ]);
    expect(batchRes).toHaveLength(2);
    expect(transientBatchFails).toBe(1);

    const exec = createD1PluginMigrationExecutor(db);
    expect(await exec.listAppliedMigrations()).toEqual([]);
    const migRes = await runD1PluginMigrations(
      db,
      [
        {
          id: 'demo',
          databaseNamespace: 'demo',
          migrations: [
            {
              id: '0001_init',
              version: 1,
              description: 'Create demo items table',
              sql: 'CREATE TABLE plugin_demo_items (id TEXT)',
            },
          ],
        },
      ],
      {
        now: () => new Date('2026-11-28T00:00:00Z'),
        nowIso: () => '2026-11-28T00:00:00Z',
        currentYear: () => 2026,
      }
    );
    expect(migRes.applied).toHaveLength(1);
    expect(createD1RecipesRepository(db)).toBeDefined();
    expect(vi.fn()).toBeDefined();
  });

  it('handles concurrent plugin migration races idempotently and isolates concurrent cold migrator calls without sharing Promises', async () => {
    const appliedRows: Array<Record<string, unknown>> = [];
    let batchMode: 'unique_match' | 'already_exists_match' | 'unique_mismatch' | 'fatal' = 'unique_match';
    const raceDb = makeMockD1({
      all: () => ({ results: appliedRows }),
      batch: () => {
        if (batchMode === 'unique_match') {
          throw new Error(
            'D1_ERROR: UNIQUE constraint failed: plugin_migrations.plugin_id, plugin_migrations.version'
          );
        }
        if (batchMode === 'already_exists_match') {
          throw new Error('D1_ERROR: table plugin_demo_items already exists');
        }
        if (batchMode === 'unique_mismatch') {
          throw new Error(
            'D1_ERROR: UNIQUE constraint failed: plugin_migrations.plugin_id, plugin_migrations.version'
          );
        }
        throw new Error('D1_ERROR: syntax error near CREATE');
      },
    });
    const executor = createD1PluginMigrationExecutor(raceDb);
    const baseParams = {
      pluginId: 'demo',
      namespace: 'demo',
      migration: {
        id: '0001_init',
        version: 1,
        description: 'Init demo table',
        sql: 'CREATE TABLE IF NOT EXISTS plugin_demo_items (id TEXT)',
      },
      statements: ['CREATE TABLE IF NOT EXISTS plugin_demo_items (id TEXT)'],
      checksumSha256: 'a'.repeat(64),
      appliedAt: '2026-12-21T00:00:00Z',
    };

    // Matching ledger row written by concurrent winner resolves UNIQUE and already-exists races cleanly.
    appliedRows.push({
      plugin_id: 'demo',
      namespace: 'demo',
      version: 1,
      migration_id: '0001_init',
      checksum_sha256: 'a'.repeat(64),
      applied_at: '2026-12-21T00:00:00Z',
    });
    batchMode = 'unique_match';
    await expect(executor.applyMigration(baseParams)).resolves.toBeUndefined();

    batchMode = 'already_exists_match';
    await expect(executor.applyMigration(baseParams)).resolves.toBeUndefined();

    // Non-matching checksum on UNIQUE conflict still fails closed.
    appliedRows[0] = {
      ...appliedRows[0],
      checksum_sha256: 'b'.repeat(64),
    };
    batchMode = 'unique_mismatch';
    await expect(executor.applyMigration(baseParams)).rejects.toThrow(/UNIQUE constraint failed/);

    // Non-race SQL error propagates directly.
    batchMode = 'fatal';
    await expect(executor.applyMigration(baseParams)).rejects.toThrow(/syntax error/);

    // Concurrent cold createLazyD1PluginMigrator calls do not share Promises: a hung/failing Request 1 never blocks Request 2.
    let listCallCount = 0;
    let rejectReq1!: (err: Error) => void;
    const req1Blocked = new Promise<never>((_resolve, reject) => {
      rejectReq1 = reject;
    });
    const isolatedDb = {
      prepare: (sql: string) => ({
        bind: () => ({
          first: async () => null,
          all: async () => ({ results: [] }),
          run: async () => ({ meta: { changes: 0 } }),
        }),
        first: async () => null,
        all: async () => {
          if (sql.includes('plugin_migrations')) {
            listCallCount += 1;
            if (listCallCount === 1) {
              return req1Blocked;
            }
          }
          return { results: [] };
        },
        run: async () => ({ meta: { changes: 0 } }),
      }),
      batch: async (stmts: readonly D1PreparedStatement[]) => stmts.map(() => ({ meta: { changes: 1 } })),
    } as unknown as D1Database;

    const migrator = createLazyD1PluginMigrator();
    const clock = {
      now: () => new Date('2026-12-21T00:00:00Z'),
      nowIso: () => '2026-12-21T00:00:00Z',
      currentYear: () => 2026,
    };
    const plugins = [
      {
        id: 'demo',
        databaseNamespace: 'demo',
        migrations: [baseParams.migration],
      },
    ];

    const req1 = migrator(isolatedDb, plugins, clock);
    const req2Result = await migrator(isolatedDb, plugins, clock);
    expect(req2Result).toBe(true);
    expect(listCallCount).toBe(2);

    rejectReq1(new Error('Simulated cross-request cancellation'));
    await expect(req1).rejects.toThrow(/Simulated cross-request cancellation/);

    // Warm third call hits synchronous WeakSet with zero SQL.
    expect(await migrator(isolatedDb, plugins, clock)).toBe(false);
    expect(listCallCount).toBe(2);

    // Empty plugin list marks WeakSet and returns false.
    const emptyDb = makeMockD1({});
    expect(await migrator(emptyDb, [], clock)).toBe(false);
    expect(await migrator(emptyDb, [], clock)).toBe(false);
  });
});
