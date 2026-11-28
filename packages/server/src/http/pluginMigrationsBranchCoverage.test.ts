import { describe, expect, it } from 'vitest';
import {
  assertScopedPluginSql,
  assertValidPluginNamespace,
  pluginIndexPrefix,
  pluginTablePrefix,
  runPluginMigrations,
  splitPluginSqlStatements,
  validatePluginMigrationSql,
  validatePluginMigrations,
  validateRegisteredPluginDatabases,
} from './pluginMigrations.js';

describe('pluginMigrations SQL scope guard and ledger behavioral coverage', () => {
  it('splits SQL with comments, escaped quotes, backticks, and bracket identifiers', () => {
    const sql = `
      -- line comment with ; inside
      CREATE TABLE [plugin_demo_items] (
        "col""name" TEXT DEFAULT 'it''s ; fine',
        \`other\` TEXT
      );
      /* block comment ; still ignored */
      CREATE INDEX idx_plugin_demo_items_a ON plugin_demo_items("col""name");
    `;
    const stmts = splitPluginSqlStatements(sql);
    expect(stmts).toHaveLength(2);
    expect(pluginTablePrefix('demo')).toBe('plugin_demo_');
    expect(pluginIndexPrefix('demo')).toBe('idx_plugin_demo_');
    expect(() => assertValidPluginNamespace('Bad-Space!')).toThrow(RangeError);
  });

  it('validates allowed DDL forms and rejects forbidden directives, triggers, system tables, and cross-namespace refs', () => {
    expect(() => validatePluginMigrationSql('demo', '   ')).toThrow(/must not be empty/);
    expect(() => validatePluginMigrationSql('demo', '123;')).toThrow(/empty statement/);
    expect(() => validatePluginMigrationSql('demo', '"plugin_demo_x"')).toThrow(
      /must start with a DDL keyword/
    );

    // Valid CREATE TEMP TABLE, UNIQUE INDEX, VIEW with CTE, ALTER TABLE (REFERENCES + RENAME TO), DROP TABLE/INDEX/VIEW
    expect(
      validatePluginMigrationSql(
        'demo',
        `
        CREATE TEMP TABLE IF NOT EXISTS plugin_demo_a (
          id TEXT PRIMARY KEY,
          parent_id TEXT REFERENCES plugin_demo_a(id)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_plugin_demo_a_id ON plugin_demo_a(id);
        CREATE VIEW IF NOT EXISTS plugin_demo_v AS
          SELECT id FROM plugin_demo_a;
        ALTER TABLE plugin_demo_a ADD COLUMN ref_id TEXT REFERENCES plugin_demo_a(id);
        ALTER TABLE plugin_demo_a RENAME TO plugin_demo_b;
        DROP INDEX IF EXISTS idx_plugin_demo_a_id;
        DROP VIEW IF EXISTS plugin_demo_v;
        DROP TABLE IF EXISTS plugin_demo_b;
        `
      )
    ).toHaveLength(8);

    // Rejected DDL statements
    const badDdl: readonly string[] = [
      'PRAGMA foreign_keys = ON;',
      'ATTACH DATABASE "x.db" AS x;',
      'CREATE TRIGGER plugin_demo_tr AFTER INSERT ON plugin_demo_a BEGIN SELECT 1; END;',
      'CREATE TEMP TRIGGER plugin_demo_tr AFTER INSERT ON plugin_demo_a BEGIN SELECT 1; END;',
      'CREATE TABLE plugin_demo_bad (id TEXT REFERENCES users(id));',
      'CREATE TABLE main.plugin_demo_bad (id TEXT);',
      'CREATE INDEX idx_plugin_demo_bad plugin_demo_a(id);',
      'CREATE INDEX bad_idx ON plugin_demo_a(id);',
      'CREATE INDEX sqlite_idx ON plugin_demo_a(id);',
      'CREATE VIRTUAL TABLE plugin_demo_fts USING fts5(a);',
      'DROP TRIGGER IF EXISTS plugin_demo_tr;',
      'INSERT INTO plugin_demo_a VALUES (1);',
      'CREATE TABLE plugin_demo_sys AS SELECT * FROM sqlite_master;',
    ];
    for (const sql of badDdl) {
      expect(() => validatePluginMigrationSql('demo', sql), sql).toThrow(RangeError);
    }
  });

  it('enforces runtime DML scoping including CTEs, comma-joins, ON CONFLICT DO UPDATE, and UPDATE OR IGNORE', () => {
    expect(() => assertScopedPluginSql('demo', '   ')).toThrow(/empty SQL/);
    expect(() => assertScopedPluginSql('demo', 'SELECT 1; SELECT 2;')).toThrow(/one SQL statement/);
    expect(() => assertScopedPluginSql('demo', '123')).toThrow(/blank SQL/);
    expect(() => assertScopedPluginSql('demo', 'CREATE TABLE plugin_demo_x (id TEXT)')).toThrow(
      /must start with/
    );

    // Allowed runtime DML
    expect(
      assertScopedPluginSql(
        'demo',
        `WITH RECURSIVE tree(id) AS (SELECT id FROM plugin_demo_a)
         SELECT t.id FROM tree AS t, plugin_demo_b b JOIN (SELECT id FROM plugin_demo_a) sub ON sub.id = b.id`
      )
    ).toContain('WITH RECURSIVE');
    expect(
      assertScopedPluginSql(
        'demo',
        `INSERT INTO plugin_demo_a(id) VALUES ('1') ON CONFLICT(id) DO UPDATE SET id = excluded.id`
      )
    ).toContain('DO UPDATE');
    expect(assertScopedPluginSql('demo', `UPDATE OR IGNORE plugin_demo_a SET id = '2'`)).toContain(
      'UPDATE OR IGNORE'
    );

    // Rejected runtime DML
    expect(() => assertScopedPluginSql('demo', 'SELECT * FROM plugin_demo_a a, users u')).toThrow(
      /forbidden/
    );
    expect(() => assertScopedPluginSql('demo', 'SELECT * FROM other_table')).toThrow(/must start with/);
    expect(() => assertScopedPluginSql('demo', 'SELECT * FROM main.plugin_demo_a')).toThrow(
      /schema-qualified/
    );
    expect(() => assertScopedPluginSql('demo', 'SELECT * FROM sqlite_master')).toThrow(/system object/);
  });

  it('validates registration metadata, duplicate namespaces, empty runs, and checksum mismatches', async () => {
    expect(() => validatePluginMigrations({ id: '   ', databaseNamespace: 'demo', migrations: [] })).toThrow(
      RangeError
    );
    expect(() =>
      validatePluginMigrations({
        id: 'p1',
        migrations: [
          { version: 1, id: '0001_init', description: 'init', sql: 'CREATE TABLE plugin_a_x(id TEXT);' },
        ],
      })
    ).toThrow(/without a databaseNamespace/);
    expect(validatePluginMigrations({ id: 'p-none' })).toEqual([]);

    expect(() =>
      validatePluginMigrations({
        id: 'p1',
        databaseNamespace: 'demo',
        migrations: [
          { version: 0, id: '0001_init', description: 'init', sql: 'CREATE TABLE plugin_demo_x(id TEXT);' },
        ],
      })
    ).toThrow(/positive integer/);
    expect(() =>
      validatePluginMigrations({
        id: 'p1',
        databaseNamespace: 'demo',
        migrations: [
          { version: 2, id: '0002_b', description: 'b', sql: 'CREATE TABLE plugin_demo_x(id TEXT);' },
          { version: 2, id: '0002_c', description: 'c', sql: 'CREATE TABLE plugin_demo_y(id TEXT);' },
        ],
      })
    ).toThrow(/strictly ascending/);
    expect(() =>
      validatePluginMigrations({
        id: 'p1',
        databaseNamespace: 'demo',
        migrations: [
          { version: 1, id: 'BAD ID!', description: 'init', sql: 'CREATE TABLE plugin_demo_x(id TEXT);' },
        ],
      })
    ).toThrow(/must match/);
    expect(() =>
      validatePluginMigrations({
        id: 'p1',
        databaseNamespace: 'demo',
        migrations: [
          { version: 1, id: '0001_dup', description: 'a', sql: 'CREATE TABLE plugin_demo_x(id TEXT);' },
          { version: 2, id: '0001_dup', description: 'b', sql: 'CREATE TABLE plugin_demo_y(id TEXT);' },
        ],
      })
    ).toThrow(/duplicate migration id/);
    expect(() =>
      validatePluginMigrations({
        id: 'p1',
        databaseNamespace: 'demo',
        migrations: [
          { version: 1, id: '0001_init', description: '   ', sql: 'CREATE TABLE plugin_demo_x(id TEXT);' },
        ],
      })
    ).toThrow(/non-empty description/);

    expect(() =>
      validateRegisteredPluginDatabases([
        { id: 'p1', databaseNamespace: 'shared', migrations: [] },
        { id: 'p2', databaseNamespace: 'shared', migrations: [] },
      ])
    ).toThrow(/Duplicate plugin databaseNamespace/);

    const clock = {
      now: () => new Date('2026-11-28T00:00:00Z'),
      nowIso: () => '2026-11-28T00:00:00Z',
      currentYear: () => 2026,
      nowMs: () => 0,
    };
    const noopResult = await runPluginMigrations(
      { listAppliedMigrations: async () => [], applyMigration: async () => {} },
      [{ id: 'p-empty' }],
      clock
    );
    expect(noopResult).toEqual({ applied: [], skipped: [] });

    await expect(
      runPluginMigrations(
        {
          listAppliedMigrations: async () => [
            {
              plugin_id: 'p1',
              namespace: 'demo',
              version: 1,
              migration_id: '0001_init',
              checksum_sha256: 'wrong-checksum',
              applied_at: '2026-11-27T00:00:00.000Z',
            },
          ],
          applyMigration: async () => {},
        },
        [
          {
            id: 'p1',
            databaseNamespace: 'demo',
            migrations: [
              {
                version: 1,
                id: '0001_init',
                description: 'init',
                sql: 'CREATE TABLE plugin_demo_x(id TEXT);',
              },
            ],
          },
        ],
        clock
      )
    ).rejects.toThrow(/checksum or identity mismatch/);
  });
});
