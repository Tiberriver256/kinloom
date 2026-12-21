import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  computeMigrationChecksum,
  WEEKLY_DIGEST_DB_NAMESPACE,
  WEEKLY_DIGEST_PLUGIN_ID,
  WEEKLY_DIGEST_PLUGIN_MIGRATIONS,
} from '@kinloom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { CliValidationError } from '../../../errors.js';
import { runMigrateCommand } from '../migrate.js';
import type { WranglerExecutor } from '../shared/wrangler.js';
import {
  detectEnabledBuiltInPlugins,
  discoverBuiltInPluginMigrations,
  mergePluginMigrations,
} from './builtinPlugins.js';
import { discoverInstalledPluginPackageMigrations } from './packagePlugins.js';
import { discoverPluginMigrations } from './pluginMigrations.js';

const tempDirs: string[] = [];

function createTempRepo(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeSyntheticPluginPackage(params: {
  readonly repoDir: string;
  readonly packageName: string;
  readonly packageJson: Record<string, unknown>;
  readonly files?: Readonly<Record<string, string>>;
}): void {
  const pkgDir = path.join(params.repoDir, 'node_modules', ...params.packageName.split('/'));
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify(params.packageJson, null, 2), 'utf8');
  if (params.files) {
    for (const [relPath, content] of Object.entries(params.files)) {
      const absPath = path.join(pkgDir, relPath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content, 'utf8');
    }
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('manifest-based CLI plugin migration discovery', () => {
  it('discovers and validates SQL migrations from installed @kinloom/plugin-* packages', async () => {
    const repoDir = createTempRepo('kinloom-pkg-migrate-ok-');
    const migrationSql = [
      'CREATE TABLE IF NOT EXISTS plugin_heirloom_notes_entries (',
      '  id TEXT PRIMARY KEY,',
      '  body TEXT NOT NULL',
      ');',
      'CREATE INDEX IF NOT EXISTS idx_plugin_heirloom_notes_entries_id ON plugin_heirloom_notes_entries(id);',
    ].join('\n');

    fs.writeFileSync(
      path.join(repoDir, 'package.json'),
      JSON.stringify(
        {
          name: 'example-family-archive',
          private: true,
          dependencies: {
            '@kinloom/plugin-heirloom-notes': '0.1.0',
            '@kinloom/plugin-stateless-ui': '0.1.0',
          },
        },
        null,
        2
      ),
      'utf8'
    );

    writeSyntheticPluginPackage({
      repoDir,
      packageName: '@kinloom/plugin-heirloom-notes',
      packageJson: {
        name: '@kinloom/plugin-heirloom-notes',
        version: '0.1.0',
        type: 'module',
        kinloom: {
          pluginId: 'kinloom-heirloom-notes',
          databaseNamespace: 'heirloom_notes',
          migrationsExport: './migrations',
        },
        exports: {
          './migrations': {
            import: './dist/migrations.mjs',
          },
        },
      },
      files: {
        'dist/migrations.mjs': `export const pluginId = 'kinloom-heirloom-notes';
export const databaseNamespace = 'heirloom_notes';
export const migrations = [
  {
    version: 1,
    id: '0001_heirloom_notes_initial',
    description: 'Create heirloom notes table',
    sql: ${JSON.stringify(migrationSql)},
  },
];
`,
      },
    });

    // Stateless plugin with no migrationsExport should be skipped without error.
    writeSyntheticPluginPackage({
      repoDir,
      packageName: '@kinloom/plugin-stateless-ui',
      packageJson: {
        name: '@kinloom/plugin-stateless-ui',
        version: '0.1.0',
        type: 'module',
        kinloom: {
          pluginId: 'kinloom-stateless-ui',
        },
      },
    });

    const result = await discoverInstalledPluginPackageMigrations(repoDir);
    expect(result.discoveredPackages).toEqual(['@kinloom/plugin-heirloom-notes']);
    expect(result.manifests).toHaveLength(1);
    expect(result.manifests[0]).toMatchObject({
      packageName: '@kinloom/plugin-heirloom-notes',
      pluginId: 'kinloom-heirloom-notes',
      databaseNamespace: 'heirloom_notes',
      migrationsExport: './migrations',
    });
    expect(result.migrations).toHaveLength(1);
    expect(result.migrations[0]).toMatchObject({
      pluginId: 'kinloom-heirloom-notes',
      namespace: 'heirloom_notes',
      version: 1,
      migrationId: '0001_heirloom_notes_initial',
      filePath: '@kinloom/plugin-heirloom-notes:heirloom_notes/0001_heirloom_notes_initial',
      checksumSha256: await computeMigrationChecksum(migrationSql),
      source: 'package',
    });
    expect(result.migrations[0]?.requirements.createdTables).toEqual(['plugin_heirloom_notes_entries']);
    expect(result.migrations[0]?.requirements.createdIndexes).toEqual([
      'idx_plugin_heirloom_notes_entries_id',
    ]);
  });

  it('rejects plugin packages whose migrations violate core-table or prefix guards', async () => {
    const repoDir = createTempRepo('kinloom-pkg-migrate-bad-sql-');
    fs.writeFileSync(
      path.join(repoDir, 'package.json'),
      JSON.stringify({
        name: 'example-family-archive',
        dependencies: { '@kinloom/plugin-unsafe': '0.1.0' },
      }),
      'utf8'
    );

    writeSyntheticPluginPackage({
      repoDir,
      packageName: '@kinloom/plugin-unsafe',
      packageJson: {
        name: '@kinloom/plugin-unsafe',
        version: '0.1.0',
        type: 'module',
        kinloom: {
          pluginId: 'kinloom-unsafe',
          databaseNamespace: 'unsafe_notes',
          migrationsExport: './migrations',
        },
        exports: { './migrations': './migrations.mjs' },
      },
      files: {
        'migrations.mjs': `export const migrations = [
  {
    version: 1,
    id: '0001_bad',
    description: 'Touches forbidden table',
    sql: 'CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY);',
  },
];
`,
      },
    });

    await expect(discoverInstalledPluginPackageMigrations(repoDir)).rejects.toThrow(CliValidationError);
  });

  it('rejects plugin packages with missing exports map entry or mismatched pluginId', async () => {
    const missingExportRepo = createTempRepo('kinloom-pkg-migrate-no-export-');
    fs.writeFileSync(
      path.join(missingExportRepo, 'package.json'),
      JSON.stringify({
        name: 'example-family-archive',
        dependencies: { '@kinloom/plugin-missing-export': '0.1.0' },
      }),
      'utf8'
    );
    writeSyntheticPluginPackage({
      repoDir: missingExportRepo,
      packageName: '@kinloom/plugin-missing-export',
      packageJson: {
        name: '@kinloom/plugin-missing-export',
        version: '0.1.0',
        kinloom: {
          pluginId: 'kinloom-missing-export',
          databaseNamespace: 'missing_export',
          migrationsExport: './migrations',
        },
        exports: { '.': './index.mjs' },
      },
    });
    await expect(discoverInstalledPluginPackageMigrations(missingExportRepo)).rejects.toThrow(
      /exports map does not expose/i
    );

    const mismatchRepo = createTempRepo('kinloom-pkg-migrate-mismatch-');
    fs.writeFileSync(
      path.join(mismatchRepo, 'package.json'),
      JSON.stringify({
        name: 'example-family-archive',
        dependencies: { '@kinloom/plugin-mismatch': '0.1.0' },
      }),
      'utf8'
    );
    writeSyntheticPluginPackage({
      repoDir: mismatchRepo,
      packageName: '@kinloom/plugin-mismatch',
      packageJson: {
        name: '@kinloom/plugin-mismatch',
        version: '0.1.0',
        type: 'module',
        kinloom: {
          pluginId: 'kinloom-expected',
          databaseNamespace: 'mismatch_ns',
          migrationsExport: './migrations',
        },
        exports: { './migrations': './migrations.mjs' },
      },
      files: {
        'migrations.mjs': `export const pluginId = 'kinloom-other';
export const migrations = [];
`,
      },
    });
    await expect(discoverInstalledPluginPackageMigrations(mismatchRepo)).rejects.toThrow(
      /does not match manifest pluginId/i
    );
  });

  it('discovers built-in weekly-digest migrations and merges with precedence filesystem > package > builtin', async () => {
    const repoDir = createTempRepo('kinloom-weekly-digest-discover-');
    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, 'src', 'worker.ts'),
      `import { createWeeklyDigestPlugin } from '@kinloom/server';
export const plugins = [createWeeklyDigestPlugin()];
`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(repoDir, 'package.json'),
      JSON.stringify({
        name: 'example-family-archive',
        dependencies: { '@kinloom/plugin-weekly-digest': '0.1.0' },
      }),
      'utf8'
    );

    const expectedWeeklyMigration = WEEKLY_DIGEST_PLUGIN_MIGRATIONS[0];
    expect(expectedWeeklyMigration).toBeDefined();

    writeSyntheticPluginPackage({
      repoDir,
      packageName: '@kinloom/plugin-weekly-digest',
      packageJson: {
        name: '@kinloom/plugin-weekly-digest',
        version: '0.1.0',
        type: 'module',
        kinloom: {
          pluginId: WEEKLY_DIGEST_PLUGIN_ID,
          databaseNamespace: WEEKLY_DIGEST_DB_NAMESPACE,
          migrationsExport: './migrations',
        },
        exports: { './migrations': './migrations.mjs' },
      },
      files: {
        'migrations.mjs': `export const pluginId = ${JSON.stringify(WEEKLY_DIGEST_PLUGIN_ID)};
export const databaseNamespace = ${JSON.stringify(WEEKLY_DIGEST_DB_NAMESPACE)};
export const migrations = ${JSON.stringify(WEEKLY_DIGEST_PLUGIN_MIGRATIONS)};
`,
      },
    });

    const detectedBuiltIn = detectEnabledBuiltInPlugins(repoDir);
    expect(detectedBuiltIn.map((spec) => spec.pluginId)).toEqual([WEEKLY_DIGEST_PLUGIN_ID]);

    const builtIn = await discoverBuiltInPluginMigrations(repoDir);
    expect(builtIn.enabledPlugins).toEqual([WEEKLY_DIGEST_PLUGIN_ID]);
    expect(builtIn.migrations.map((m) => m.migrationId)).toEqual(
      WEEKLY_DIGEST_PLUGIN_MIGRATIONS.map((m) => m.id)
    );

    const pkg = await discoverInstalledPluginPackageMigrations(repoDir);
    expect(pkg.discoveredPackages).toEqual(['@kinloom/plugin-weekly-digest']);

    // Package takes precedence over builtin when both supply the same (pluginId, version).
    const pkgOverBuiltIn = mergePluginMigrations([], pkg.migrations, builtIn.migrations);
    expect(pkgOverBuiltIn).toHaveLength(WEEKLY_DIGEST_PLUGIN_MIGRATIONS.length);
    expect(pkgOverBuiltIn[0]?.source).toBe('package');

    // Filesystem takes precedence over both package and builtin.
    const fsDir = path.join(repoDir, 'migrations', 'plugins', WEEKLY_DIGEST_DB_NAMESPACE);
    fs.mkdirSync(fsDir, { recursive: true });
    fs.writeFileSync(
      path.join(fsDir, `${expectedWeeklyMigration?.id}.sql`),
      `-- plugin_id: ${WEEKLY_DIGEST_PLUGIN_ID}\n${expectedWeeklyMigration?.sql ?? ''}`,
      'utf8'
    );
    const fsMigrations = await discoverPluginMigrations(path.join(repoDir, 'migrations', 'plugins'));
    const fsOverAll = mergePluginMigrations(fsMigrations, pkg.migrations, builtIn.migrations);
    expect(fsOverAll[0]?.source).toBe('filesystem');
  });

  it('runs end-to-end kinloom migrate dry-run with discovered @kinloom/plugin-* package migrations', async () => {
    const repoDir = createTempRepo('kinloom-migrate-pkg-e2e-');
    const migrationSql =
      'CREATE TABLE IF NOT EXISTS plugin_custom_notes_entries (id TEXT PRIMARY KEY, body TEXT NOT NULL);';

    fs.writeFileSync(
      path.join(repoDir, 'wrangler.jsonc'),
      JSON.stringify({ d1_databases: [{ binding: 'DB', database_name: 'example-archive-db' }] }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(repoDir, 'package.json'),
      JSON.stringify({
        name: 'example-archive',
        dependencies: { '@kinloom/plugin-custom-notes': '0.1.0' },
      }),
      'utf8'
    );
    writeSyntheticPluginPackage({
      repoDir,
      packageName: '@kinloom/plugin-custom-notes',
      packageJson: {
        name: '@kinloom/plugin-custom-notes',
        version: '0.1.0',
        type: 'module',
        kinloom: {
          pluginId: 'kinloom-custom-notes',
          databaseNamespace: 'custom_notes',
          migrationsExport: './migrations',
        },
        exports: { './migrations': './migrations.mjs' },
      },
      files: {
        'migrations.mjs': `export const pluginId = 'kinloom-custom-notes';
export const databaseNamespace = 'custom_notes';
export const migrations = [
  {
    version: 1,
    id: '0001_custom_notes_initial',
    description: 'Create custom notes table',
    sql: ${JSON.stringify(migrationSql)},
  },
];
`,
      },
    });

    const coreMigrationsDir = path.join(repoDir, 'migrations');
    fs.mkdirSync(coreMigrationsDir, { recursive: true });
    fs.writeFileSync(
      path.join(coreMigrationsDir, '0001_core.sql'),
      'CREATE TABLE IF NOT EXISTS plugin_migrations (plugin_id TEXT, namespace TEXT, version INTEGER, migration_id TEXT, checksum_sha256 TEXT, applied_at TEXT);',
      'utf8'
    );

    const mockWrangler: WranglerExecutor = async (_bin, args) => {
      const cmdIdx = args.indexOf('--command');
      const sql = cmdIdx !== -1 ? (args[cmdIdx + 1] ?? '') : '';
      if (sql.includes('sqlite_master')) {
        return {
          stdout: JSON.stringify([
            {
              success: true,
              results: [{ type: 'table', name: 'plugin_migrations' }],
            },
            { success: true, results: [{ name: '0001_core.sql' }] },
            { success: true, results: [] },
          ]),
          stderr: '',
        };
      }
      return { stdout: JSON.stringify([{ success: true, results: [] }]), stderr: '' };
    };

    const dry = await runMigrateCommand({
      repoDir,
      target: 'local',
      dryRun: true,
      migrationsDir: coreMigrationsDir,
      execWrangler: mockWrangler,
    });
    expect(dry.ok).toBe(true);
    expect(dry.verified).toBe(false);
    expect(dry.discoveredPluginPackages).toEqual(['@kinloom/plugin-custom-notes']);
    expect(dry.pluginPending?.map((p) => `${p.namespace}/${p.migrationId}`)).toEqual([
      'custom_notes/0001_custom_notes_initial',
    ]);
    expect(dry.rendered).toContain('Plugin packages: @kinloom/plugin-custom-notes');
  });
});
