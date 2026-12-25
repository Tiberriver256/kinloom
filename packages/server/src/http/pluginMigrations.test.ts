import type { AppliedPluginMigrationRecord, KinloomServerPlugin } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { FixedClock } from '../adapters/systemClock.js';
import { KinloomHttpError } from '../errors.js';
import {
  assertScopedPluginSql,
  assertValidPluginNamespace,
  computeMigrationChecksum,
  FORBIDDEN_PLUGIN_CORE_TABLES,
  type PluginMigrationExecutor,
  pluginIndexPrefix,
  pluginTablePrefix,
  runPluginMigrations,
  splitPluginSqlStatements,
  validatePluginMigrationSql,
  validatePluginMigrations,
  validateRegisteredPluginDatabases,
} from './pluginMigrations.js';

describe('pluginMigrations static DDL guard, runtime SQL scope guard, and runner', () => {
  it('validates plugin namespaces and prefixes', () => {
    expect(assertValidPluginNamespace('recipes')).toBe('recipes');
    expect(pluginTablePrefix('recipes')).toBe('plugin_recipes_');
    expect(pluginIndexPrefix('recipes')).toBe('idx_plugin_recipes_');

    expect(() => assertValidPluginNamespace('a')).toThrow(RangeError);
    expect(() => assertValidPluginNamespace('BadCaps')).toThrow(RangeError);
    expect(() => assertValidPluginNamespace('bad-dash')).toThrow(RangeError);
    expect(() => assertValidPluginNamespace('1digit')).toThrow(RangeError);
  });

  it('splits multi-statement SQL while preserving semicolons inside strings and stripping comments', () => {
    const sql = `
      -- Leading comment with ; semicolon
      CREATE TABLE IF NOT EXISTS plugin_demo_items (
        id TEXT PRIMARY KEY,
        note TEXT NOT NULL DEFAULT 'semi;colon''quoted'
      );
      /* Block comment; with ; semicolons */
      CREATE INDEX IF NOT EXISTS idx_plugin_demo_items_id ON plugin_demo_items (id);
    `;
    const statements = splitPluginSqlStatements(sql);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain("'semi;colon''quoted'");
    expect(statements[1]).toContain('idx_plugin_demo_items_id');
  });

  it('allows valid namespaced DDL (tables, indexes, FKs, alter, view, drop) and rejects core/cross-namespace escapes', () => {
    const validDdl = `
      CREATE TABLE IF NOT EXISTS plugin_demo_items (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT 'entities'
      );
      CREATE TABLE IF NOT EXISTS plugin_demo_notes (
        id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL REFERENCES plugin_demo_items(id) ON DELETE CASCADE
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_plugin_demo_items_title ON plugin_demo_items (title);
      ALTER TABLE plugin_demo_items ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
      CREATE VIEW IF NOT EXISTS plugin_demo_active_items AS SELECT id FROM plugin_demo_items WHERE archived = 0;
      DROP VIEW IF EXISTS plugin_demo_active_items;
      DROP INDEX IF EXISTS idx_plugin_demo_items_title;
      DROP TABLE IF EXISTS plugin_demo_notes;
    `;
    const stmts = validatePluginMigrationSql('demo', validDdl);
    expect(stmts).toHaveLength(8);

    // Rejects core tables, cross-namespace tables, unprefixed indexes, core FK references, triggers, pragmas, schema qualifiers
    const invalidCases: string[] = [
      '',
      '   -- only comment',
      'CREATE TABLE entities (id TEXT);',
      'CREATE TABLE plugin_other_items (id TEXT);',
      'CREATE TABLE main.plugin_demo_items (id TEXT);',
      'CREATE TABLE plugin_demo_bad_fk (id TEXT, person_id TEXT REFERENCES entities(id));',
      'CREATE INDEX idx_wrong_prefix ON plugin_demo_items (id);',
      'CREATE INDEX idx_plugin_demo_bad ON entities (id);',
      'CREATE INDEX idx_plugin_demo_missing_on plugin_demo_items (id);',
      'ALTER TABLE users ADD COLUMN hack TEXT;',
      'ALTER TABLE plugin_demo_items RENAME TO users;',
      'ALTER TABLE plugin_demo_items ADD COLUMN ref TEXT REFERENCES users(email);',
      'CREATE TRIGGER plugin_demo_trig AFTER INSERT ON plugin_demo_items BEGIN SELECT 1; END;',
      'CREATE VIEW plugin_demo_bad_view AS SELECT * FROM users;',
      'CREATE VIEW bad_view_name AS SELECT * FROM plugin_demo_items;',
      'PRAGMA foreign_keys = OFF;',
      'ATTACH DATABASE ":memory:" AS evil;',
      'VACUUM;',
      'REINDEX;',
      'DETACH DATABASE evil;',
      'DROP TRIGGER plugin_demo_trig;',
      'DROP TABLE users;',
      'DROP INDEX idx_wrong;',
      'SELECT * FROM plugin_demo_items;',
      'CREATE VIRTUAL TABLE plugin_demo_fts USING fts5(title);',
      'CREATE TABLE plugin_demo_sys (id TEXT CHECK (id != sqlite_master));',
    ];
    for (const badSql of invalidCases) {
      expect(() => validatePluginMigrationSql('demo', badSql), `expected rejection for: ${badSql}`).toThrow(
        RangeError
      );
    }
  });

  it('enforces runtime SQL scope guard with KinloomHttpError(500, PLUGIN_SQL_SCOPE_VIOLATION)', () => {
    expect(
      assertScopedPluginSql(
        'recipes',
        "SELECT r.id, r.title FROM plugin_recipes_items r INNER JOIN plugin_recipes_stars s ON s.recipe_id = r.id WHERE r.course = 'other'"
      )
    ).toContain('plugin_recipes_items');

    expect(
      assertScopedPluginSql(
        'recipes',
        `WITH active AS (SELECT id FROM plugin_recipes_items WHERE deleted_at IS NULL)
         SELECT a.id FROM active a JOIN plugin_recipes_photos p ON p.recipe_id = a.id`
      )
    ).toContain('WITH active');

    expect(
      assertScopedPluginSql(
        'recipes',
        'INSERT INTO plugin_recipes_stars (recipe_id, actor_key, created_at) VALUES (?, ?, ?) ON CONFLICT(recipe_id, actor_key) DO UPDATE SET created_at = excluded.created_at'
      )
    ).toContain('DO UPDATE SET');

    expect(
      assertScopedPluginSql(
        'recipes',
        'UPDATE OR IGNORE plugin_recipes_items SET star_count = (SELECT COUNT(*) FROM plugin_recipes_stars WHERE recipe_id = ?) WHERE id = ?'
      )
    ).toContain('UPDATE OR IGNORE');

    expect(
      assertScopedPluginSql(
        'recipes',
        'DELETE FROM plugin_recipes_stars WHERE recipe_id = ? AND actor_key = ?'
      )
    ).toContain('DELETE FROM');

    const badRuntimeQueries: string[] = [
      '',
      'SELECT * FROM plugin_recipes_items; DELETE FROM plugin_recipes_items;',
      'SELECT * FROM entities;',
      'SELECT * FROM plugin_recipes_items r, users u WHERE r.created_by_id = u.email;',
      'SELECT * FROM (SELECT email FROM users);',
      'SELECT * FROM plugin_other_items;',
      'SELECT name FROM sqlite_master;',
      'SELECT * FROM main.plugin_recipes_items;',
      'PRAGMA table_info(users);',
      'ATTACH DATABASE "foo" AS bar;',
      'CREATE TABLE plugin_recipes_sneaky (id TEXT);',
      'DROP TABLE plugin_recipes_items;',
      'UPDATE users SET role = "admin";',
      'INSERT INTO plugin_migrations (plugin_id) VALUES (?);',
    ];

    for (const badSql of badRuntimeQueries) {
      let caught: unknown;
      try {
        assertScopedPluginSql('recipes', badSql);
      } catch (err) {
        caught = err;
      }
      expect(caught, `expected KinloomHttpError for: ${badSql}`).toBeInstanceOf(KinloomHttpError);
      const httpErr = caught as KinloomHttpError;
      expect(httpErr.status).toBe(500);
      expect(httpErr.code).toBe('PLUGIN_SQL_SCOPE_VIOLATION');
    }

    // Confirm every forbidden core table in spec is blocked
    for (const coreTable of FORBIDDEN_PLUGIN_CORE_TABLES) {
      expect(() => assertScopedPluginSql('recipes', `SELECT * FROM ${coreTable}`)).toThrow(KinloomHttpError);
    }
  });

  it('enforces full FROM-clause scoping across subqueries, index hints, and JOIN comma-joins', () => {
    const validQueries: string[] = [
      'SELECT sub.id, i.title FROM (SELECT id FROM plugin_recipes_items) AS sub, plugin_recipes_items i WHERE sub.id = i.id',
      'SELECT i.id FROM (SELECT 1) sub, plugin_recipes_items i',
      'SELECT i.id FROM plugin_recipes_items NOT INDEXED, plugin_recipes_stars s WHERE s.recipe_id = i.id',
      'SELECT i.id FROM plugin_recipes_items AS i NOT INDEXED, plugin_recipes_stars s WHERE s.recipe_id = i.id',
      'SELECT i.id FROM plugin_recipes_items INDEXED BY idx_plugin_recipes_x, plugin_recipes_stars s WHERE s.recipe_id = i.id',
      'SELECT a.id FROM plugin_recipes_items a JOIN plugin_recipes_items b ON a.id = b.id, plugin_recipes_stars s WHERE s.recipe_id = a.id',
      'SELECT a.id FROM plugin_recipes_items a LEFT OUTER JOIN plugin_recipes_stars s USING (recipe_id), plugin_recipes_photos p WHERE p.recipe_id = a.id',
      'SELECT a.id FROM plugin_recipes_items a CROSS JOIN plugin_recipes_stars s, plugin_recipes_photos p',
      'SELECT a.id FROM (plugin_recipes_items a JOIN plugin_recipes_stars s ON s.recipe_id = a.id) WHERE a.id = ?',
      'SELECT a.id FROM (WITH c AS (SELECT id FROM plugin_recipes_items) SELECT id FROM c) sub',
    ];
    for (const sql of validQueries) {
      expect(assertScopedPluginSql('recipes', sql), `expected valid query: ${sql}`).toBe(sql);
    }

    const bypassQueries: string[] = [
      'SELECT u.label FROM (SELECT 1) AS sub, users u',
      'SELECT u.label FROM (SELECT 1) sub, users u',
      'SELECT u.label FROM (SELECT 1), users u',
      'SELECT u.label FROM ((SELECT 1)) AS sub, users u',
      'SELECT u.label FROM (plugin_recipes_items a, users u)',
      'SELECT u.label FROM plugin_recipes_items NOT INDEXED, users u',
      'SELECT u.label FROM plugin_recipes_items r NOT INDEXED, users u',
      'SELECT u.label FROM plugin_recipes_items INDEXED BY idx_plugin_recipes_x, users u',
      'SELECT u.label FROM plugin_recipes_items INDEXED BY idx_other_x',
      'SELECT u.label FROM plugin_recipes_items a JOIN plugin_recipes_items b ON a.id = b.id, users u',
      'SELECT u.label FROM plugin_recipes_items a LEFT JOIN plugin_recipes_items b ON (a.id = b.id AND a.id IN (1, 2)), users u',
      'SELECT u.label FROM plugin_recipes_items a JOIN plugin_recipes_stars s USING (recipe_id), users u',
      'SELECT u.label FROM plugin_recipes_items a CROSS JOIN plugin_recipes_stars s, users u',
      'SELECT a.id FROM plugin_recipes_items a JOIN plugin_recipes_stars s ON EXISTS (SELECT 1 FROM users WHERE id = a.id)',
      'SELECT u.label FROM (SELECT 1) AS sub, plugin_other_items u',
      'SELECT * FROM ()',
      'SELECT * FROM (SELECT 1',
      'SELECT * FROM plugin_recipes_items NOT foo',
      'SELECT * FROM plugin_recipes_items INDEXED foo',
      'SELECT * FROM plugin_recipes_items AS',
      'SELECT * FROM plugin_recipes_items a LEFT users u',
      'SELECT * FROM plugin_recipes_items a JOIN plugin_recipes_stars s USING id',
    ];
    for (const badSql of bypassQueries) {
      let caught: unknown;
      try {
        assertScopedPluginSql('recipes', badSql);
      } catch (err) {
        caught = err;
      }
      expect(caught, `expected KinloomHttpError for: ${badSql}`).toBeInstanceOf(KinloomHttpError);
      const httpErr = caught as KinloomHttpError;
      expect(httpErr.status).toBe(500);
      expect(httpErr.code).toBe('PLUGIN_SQL_SCOPE_VIOLATION');
    }
  });

  it('validates CREATE TABLE ... AS SELECT (CTAS) queries in plugin migrations', () => {
    const validCtas: string[] = [
      'CREATE TABLE plugin_recipes_copy AS SELECT id, title FROM plugin_recipes_items;',
      'CREATE TABLE IF NOT EXISTS plugin_recipes_copy AS WITH c AS (SELECT id FROM plugin_recipes_items) SELECT id FROM c;',
      'CREATE TEMP TABLE plugin_recipes_tmp AS SELECT id FROM plugin_recipes_items;',
    ];
    for (const sql of validCtas) {
      expect(validatePluginMigrationSql('recipes', sql), `expected valid CTAS: ${sql}`).toHaveLength(1);
    }

    const invalidCtas: string[] = [
      'CREATE TABLE plugin_recipes_copy AS SELECT id, label FROM users;',
      'CREATE TABLE plugin_recipes_copy AS WITH c AS (SELECT * FROM users) SELECT * FROM c;',
      'CREATE TABLE plugin_recipes_copy AS WITH _ AS (SELECT 1) SELECT email FROM users AS u;',
      'CREATE TEMP TABLE plugin_recipes_copy AS SELECT id FROM users;',
      'CREATE TEMPORARY TABLE IF NOT EXISTS plugin_recipes_copy AS SELECT id FROM agent_tokens;',
      'CREATE TABLE plugin_recipes_copy AS SELECT id FROM plugin_other_items;',
      'CREATE TABLE plugin_recipes_copy AS SELECT u.label FROM (SELECT 1) AS sub, users u;',
      'CREATE TABLE plugin_recipes_copy AS;',
      'CREATE TABLE plugin_recipes_copy AS DROP TABLE plugin_recipes_items;',
      'CREATE TABLE plugin_recipes_copy INVALID;',
    ];
    for (const badSql of invalidCtas) {
      expect(
        () => validatePluginMigrationSql('recipes', badSql),
        `expected RangeError for: ${badSql}`
      ).toThrow(RangeError);
    }
  });

  it('strictly parses SQLite WITH headers and blocks CTE alias-confusion bypasses in runtime and DDL SQL', () => {
    // Valid multi-CTE queries with MATERIALIZED / NOT MATERIALIZED, column lists, RECURSIVE, and aliased plugin tables
    const validRuntimeCtes: string[] = [
      `WITH
        first_cte (id, title) AS MATERIALIZED (
          SELECT id, title FROM plugin_recipes_items AS i
        ),
        second_cte AS NOT MATERIALIZED (
          SELECT f.id, s.actor_key
          FROM first_cte AS f
          JOIN plugin_recipes_stars AS s ON s.recipe_id = f.id
        )
       SELECT s.id, s.actor_key FROM second_cte AS s`,
      `WITH RECURSIVE tree (id, parent_id) AS (
        SELECT id, parent_id FROM plugin_recipes_items AS i WHERE parent_id IS NULL
        UNION ALL
        SELECT c.id, c.parent_id FROM plugin_recipes_items AS c JOIN tree AS t ON c.parent_id = t.id
      )
      SELECT id FROM tree AS t`,
      `WITH seed AS (SELECT id FROM plugin_recipes_items AS i)
       SELECT id FROM (WITH nested AS (SELECT id FROM seed) SELECT id FROM nested) AS sub`,
    ];
    for (const sql of validRuntimeCtes) {
      expect(assertScopedPluginSql('recipes', sql), `expected valid runtime CTE: ${sql}`).toBe(sql);
    }

    // Valid CREATE VIEW with WITH CTE and optional view column list
    const validViewDdl: string[] = [
      'CREATE VIEW plugin_recipes_v AS WITH c AS (SELECT id FROM plugin_recipes_items AS i) SELECT id FROM c;',
      'CREATE VIEW plugin_recipes_v (id) AS WITH c (id) AS MATERIALIZED (SELECT id FROM plugin_recipes_items) SELECT id FROM c;',
    ];
    for (const sql of validViewDdl) {
      expect(validatePluginMigrationSql('recipes', sql), `expected valid view DDL: ${sql}`).toHaveLength(1);
    }

    // Runtime bypass and malformed WITH queries must fail with KinloomHttpError(500, PLUGIN_SQL_SCOPE_VIOLATION)
    const invalidRuntimeCtes: string[] = [
      'WITH _ AS (SELECT 1) SELECT email FROM users AS u',
      "WITH _ AS (SELECT 1) UPDATE users AS u SET role = 'admin'",
      'WITH _ AS (SELECT 1) DELETE FROM users AS u',
      'WITH _ AS (SELECT 1) SELECT email FROM (WITH __ AS (SELECT 1) SELECT email FROM users AS u) AS sub',
      'WITH users AS (SELECT 1) SELECT * FROM users',
      'WITH "users" AS (SELECT 1) SELECT * FROM "users"',
      'WITH a AS (SELECT * FROM b), b AS (SELECT id FROM plugin_recipes_items) SELECT * FROM a',
      'WITH a AS (SELECT * FROM a) SELECT * FROM a',
      'WITH AS (SELECT 1) SELECT 1',
      'WITH () AS (SELECT 1) SELECT 1',
      'WITH a () AS (SELECT 1) SELECT 1 FROM a',
      'WITH a SELECT 1',
      'WITH a AS NOT (SELECT 1) SELECT 1 FROM a',
      'WITH a AS SELECT 1',
      'WITH a AS () SELECT 1 FROM a',
      'WITH a AS (SELECT 1)',
      'WITH a AS (SELECT 1), SELECT 1 FROM a',
      'WITH a AS (SELECT 1) DROP TABLE plugin_recipes_items',
    ];
    for (const badSql of invalidRuntimeCtes) {
      let caught: unknown;
      try {
        assertScopedPluginSql('recipes', badSql);
      } catch (err) {
        caught = err;
      }
      expect(caught, `expected KinloomHttpError for: ${badSql}`).toBeInstanceOf(KinloomHttpError);
      const httpErr = caught as KinloomHttpError;
      expect(httpErr.status).toBe(500);
      expect(httpErr.code).toBe('PLUGIN_SQL_SCOPE_VIOLATION');
    }

    // Migration DDL bypass and malformed CREATE VIEW queries must fail with RangeError
    const invalidDdlCtes: string[] = [
      'CREATE VIEW plugin_recipes_v AS SELECT * FROM (WITH _ AS (SELECT 1) SELECT email FROM users AS u)',
      'CREATE VIEW plugin_recipes_v AS WITH _ AS (SELECT 1) SELECT email FROM users AS u',
      'CREATE TABLE plugin_recipes_copy AS WITH _ AS (SELECT 1) SELECT email FROM users AS u',
      'CREATE VIEW plugin_recipes_v SELECT id FROM plugin_recipes_items',
      'CREATE VIEW plugin_recipes_v AS DROP TABLE plugin_recipes_items',
    ];
    for (const badSql of invalidDdlCtes) {
      expect(
        () => validatePluginMigrationSql('recipes', badSql),
        `expected RangeError for: ${badSql}`
      ).toThrow(RangeError);
    }
  });

  it('validates plugin migration ordering, IDs, duplicate namespaces, and idempotent runner with checksum drift rejection', async () => {
    const validPlugin: KinloomServerPlugin = {
      id: 'kinloom-demo',
      name: 'Demo Plugin',
      databaseNamespace: 'demo',
      migrations: [
        {
          version: 1,
          id: '0001_demo_init',
          description: 'Create demo items table',
          sql: 'CREATE TABLE IF NOT EXISTS plugin_demo_items (id TEXT PRIMARY KEY);',
        },
        {
          version: 2,
          id: '0002_demo_index',
          description: 'Create demo items index',
          sql: 'CREATE INDEX IF NOT EXISTS idx_plugin_demo_items_id ON plugin_demo_items (id);',
        },
      ],
    };

    expect(validatePluginMigrations(validPlugin)).toHaveLength(2);
    expect(validatePluginMigrations({ id: 'no-db' })).toEqual([]);

    // Invalid plugin registrations
    expect(() =>
      validatePluginMigrations({
        id: 'missing-ns',
        ...(validPlugin.migrations ? { migrations: validPlugin.migrations } : {}),
      })
    ).toThrow(/without a databaseNamespace/);

    expect(() =>
      validatePluginMigrations({
        id: 'bad-order',
        databaseNamespace: 'demo',
        migrations: [
          {
            version: 2,
            id: '0002_first',
            description: 'First',
            sql: 'CREATE TABLE plugin_demo_a (id TEXT);',
          },
          {
            version: 2,
            id: '0002_dup_ver',
            description: 'Second',
            sql: 'CREATE TABLE plugin_demo_b (id TEXT);',
          },
        ],
      })
    ).toThrow(/strictly ascending/);

    expect(() =>
      validatePluginMigrations({
        id: 'bad-id',
        databaseNamespace: 'demo',
        migrations: [
          {
            version: 1,
            id: 'INVALID ID',
            description: 'Bad',
            sql: 'CREATE TABLE plugin_demo_a (id TEXT);',
          },
        ],
      })
    ).toThrow(RangeError);

    expect(() =>
      validatePluginMigrations({
        id: 'dup-id',
        databaseNamespace: 'demo',
        migrations: [
          {
            version: 1,
            id: '0001_same',
            description: 'One',
            sql: 'CREATE TABLE plugin_demo_a (id TEXT);',
          },
          {
            version: 2,
            id: '0001_same',
            description: 'Two',
            sql: 'CREATE TABLE plugin_demo_b (id TEXT);',
          },
        ],
      })
    ).toThrow(/duplicate migration id/);

    expect(() =>
      validateRegisteredPluginDatabases([validPlugin, { id: 'kinloom-demo-2', databaseNamespace: 'demo' }])
    ).toThrow(/Duplicate plugin databaseNamespace 'demo'/);

    // Runner test: zero DB touch when no plugins declare migrations
    let listCalls = 0;
    const ledger: AppliedPluginMigrationRecord[] = [];
    const appliedStatements: string[][] = [];
    const executor: PluginMigrationExecutor = {
      async listAppliedMigrations() {
        listCalls += 1;
        return [...ledger];
      },
      async applyMigration(params) {
        appliedStatements.push([...params.statements]);
        ledger.push({
          plugin_id: params.pluginId,
          namespace: params.namespace,
          version: params.migration.version,
          migration_id: params.migration.id,
          checksum_sha256: params.checksumSha256,
          applied_at: params.appliedAt,
        });
      },
    };
    const clock = new FixedClock('2026-11-27T12:00:00.000Z');

    const emptyRun = await runPluginMigrations(executor, [{ id: 'static' }], clock);
    expect(emptyRun).toEqual({ applied: [], skipped: [] });
    expect(listCalls).toBe(0);

    // First run applies both migrations
    const firstRun = await runPluginMigrations(executor, [validPlugin], clock);
    expect(firstRun.applied).toHaveLength(2);
    expect(firstRun.skipped).toEqual([]);
    expect(appliedStatements).toHaveLength(2);
    expect(firstRun.applied[0]!.checksum_sha256).toBe(
      await computeMigrationChecksum(validPlugin.migrations?.[0]?.sql ?? '')
    );

    // Second run is strictly idempotent
    const secondRun = await runPluginMigrations(executor, [validPlugin], clock);
    expect(secondRun.applied).toEqual([]);
    expect(secondRun.skipped).toHaveLength(2);
    expect(appliedStatements).toHaveLength(2);

    // Mutated SQL for an already-applied version fails fast with RangeError
    const mutatedPlugin: KinloomServerPlugin = {
      ...validPlugin,
      migrations: [
        {
          version: 1,
          id: '0001_demo_init',
          description: 'Mutated SQL',
          sql: 'CREATE TABLE IF NOT EXISTS plugin_demo_items (id TEXT PRIMARY KEY, extra TEXT);',
        },
      ],
    };
    await expect(runPluginMigrations(executor, [mutatedPlugin], clock)).rejects.toThrow(
      /checksum or identity mismatch/
    );
  });
});
