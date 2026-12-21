import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PluginSqlMigration } from '@kinloom/core';
import {
  assertValidPluginNamespace,
  computeMigrationChecksum,
  validatePluginMigrations,
} from '@kinloom/server';
import { CliValidationError } from '../../../errors.js';
import { parseMigrationSchemaRequirements } from './sqlParser.js';
import { type DiscoveredPluginMigration, isPlainRecord } from './types.js';

const KINLOOM_PLUGIN_PACKAGE_PREFIX = '@kinloom/plugin-';
const DEPENDENCY_SECTIONS = ['dependencies', 'optionalDependencies'] as const;

export interface KinloomPluginPackageManifest {
  readonly packageName: string;
  readonly pluginId: string;
  readonly databaseNamespace: string;
  readonly migrationsExport: string;
  readonly packageDir: string;
}

function readJsonObject(filePath: string, label: string): Record<string, unknown> | null {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new CliValidationError(
      `Failed to parse ${label} at '${filePath}': ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (!isPlainRecord(parsed)) {
    throw new CliValidationError(`Invalid ${label} at '${filePath}': expected a JSON object.`);
  }
  return parsed;
}

function findInstalledPackageDir(repoDir: string, packageName: string): string | null {
  const pkgSegments = packageName.split('/');
  let current = path.resolve(repoDir);
  while (true) {
    const candidateDir = path.join(current, 'node_modules', ...pkgSegments);
    const candidatePkgJson = path.join(candidateDir, 'package.json');
    if (fs.existsSync(candidatePkgJson) && fs.statSync(candidatePkgJson).isFile()) {
      return candidateDir;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function resolveExportEntryTarget(exportEntry: unknown): string | null {
  if (typeof exportEntry === 'string') {
    return exportEntry;
  }
  if (!isPlainRecord(exportEntry)) {
    return null;
  }
  for (const condition of ['import', 'node', 'default'] as const) {
    const nested = exportEntry[condition];
    if (typeof nested === 'string') {
      return nested;
    }
    if (isPlainRecord(nested)) {
      const resolved = resolveExportEntryTarget(nested);
      if (resolved) {
        return resolved;
      }
    }
  }
  return null;
}

function resolvePackageMigrationsFile(
  packageDir: string,
  packageName: string,
  pkgJson: Record<string, unknown>,
  migrationsExport: string
): string {
  if (!migrationsExport.startsWith('./') || migrationsExport.includes('\u0000')) {
    throw new CliValidationError(
      `Invalid kinloom.migrationsExport '${migrationsExport}' in '${packageName}': must be a relative subpath starting with './'.`
    );
  }

  let targetRel: string | null = null;
  const exportsField = pkgJson['exports'];
  if (isPlainRecord(exportsField) && migrationsExport in exportsField) {
    targetRel = resolveExportEntryTarget(exportsField[migrationsExport]);
  }
  if (!targetRel) {
    throw new CliValidationError(
      `Plugin package '${packageName}' declares kinloom.migrationsExport '${migrationsExport}', but its package.json exports map does not expose '${migrationsExport}'.`
    );
  }

  const resolvedPackageDir = fs.realpathSync(packageDir);
  const candidatePath = path.resolve(resolvedPackageDir, targetRel);
  if (!fs.existsSync(candidatePath) || !fs.statSync(candidatePath).isFile()) {
    throw new CliValidationError(
      `Plugin package '${packageName}' migrations export '${migrationsExport}' resolved to missing file '${candidatePath}'.`
    );
  }
  const realCandidate = fs.realpathSync(candidatePath);
  const relFromPackage = path.relative(resolvedPackageDir, realCandidate);
  if (relFromPackage.startsWith('..') || path.isAbsolute(relFromPackage)) {
    throw new CliValidationError(
      `Plugin package '${packageName}' migrations export '${migrationsExport}' escapes package directory.`
    );
  }
  return realCandidate;
}

function parsePluginSqlMigrationsArray(
  rawMigrations: unknown,
  packageName: string
): readonly PluginSqlMigration[] {
  if (!Array.isArray(rawMigrations)) {
    throw new CliValidationError(
      `Plugin package '${packageName}' migrations module must export a 'migrations' array.`
    );
  }
  const parsed: PluginSqlMigration[] = [];
  for (let i = 0; i < rawMigrations.length; i += 1) {
    const item = rawMigrations[i];
    if (!isPlainRecord(item)) {
      throw new CliValidationError(
        `Plugin package '${packageName}' migration entry at index ${i} must be an object.`
      );
    }
    const version = item['version'];
    const id = item['id'];
    const description = item['description'];
    const sql = item['sql'];
    if (
      typeof version !== 'number' ||
      !Number.isSafeInteger(version) ||
      typeof id !== 'string' ||
      typeof description !== 'string' ||
      typeof sql !== 'string'
    ) {
      throw new CliValidationError(
        `Plugin package '${packageName}' migration entry at index ${i} must provide numeric version and string id, description, and sql.`
      );
    }
    parsed.push({ version, id, description, sql });
  }
  return parsed;
}

/**
 * Discovers installed `@kinloom/plugin-*` packages declared in `<repo>/package.json`
 * that expose `"kinloom": { "pluginId", "databaseNamespace", "migrationsExport" }`,
 * loads each package's migrations export, and validates every migration with `validatePluginMigrations`.
 */
export async function discoverInstalledPluginPackageMigrations(repoDir: string): Promise<{
  readonly discoveredPackages: readonly string[];
  readonly manifests: readonly KinloomPluginPackageManifest[];
  readonly migrations: readonly DiscoveredPluginMigration[];
}> {
  const resolvedRepo = path.resolve(repoDir);
  const rootPkgJson = readJsonObject(path.join(resolvedRepo, 'package.json'), 'archive package.json');
  if (!rootPkgJson) {
    return { discoveredPackages: [], manifests: [], migrations: [] };
  }

  const candidatePackages = new Set<string>();
  for (const section of DEPENDENCY_SECTIONS) {
    const deps = rootPkgJson[section];
    if (!isPlainRecord(deps)) {
      continue;
    }
    for (const pkgName of Object.keys(deps)) {
      if (pkgName.startsWith(KINLOOM_PLUGIN_PACKAGE_PREFIX)) {
        candidatePackages.add(pkgName);
      }
    }
  }

  const sortedPackages = [...candidatePackages].sort((a, b) => a.localeCompare(b));
  const manifests: KinloomPluginPackageManifest[] = [];
  const discovered: DiscoveredPluginMigration[] = [];

  for (const packageName of sortedPackages) {
    const packageDir = findInstalledPackageDir(resolvedRepo, packageName);
    if (!packageDir) {
      continue;
    }
    const pkgJson = readJsonObject(path.join(packageDir, 'package.json'), `package '${packageName}'`);
    if (!pkgJson) {
      continue;
    }
    const kinloomMeta = pkgJson['kinloom'];
    if (!isPlainRecord(kinloomMeta)) {
      continue;
    }
    const migrationsExport = kinloomMeta['migrationsExport'];
    if (migrationsExport === undefined || migrationsExport === null) {
      continue;
    }
    if (typeof migrationsExport !== 'string' || migrationsExport.trim().length === 0) {
      throw new CliValidationError(
        `Invalid kinloom.migrationsExport in '${packageName}': expected a non-empty string.`
      );
    }

    const rawPluginId = kinloomMeta['pluginId'];
    if (typeof rawPluginId !== 'string' || rawPluginId.trim().length === 0) {
      throw new CliValidationError(
        `Invalid kinloom.pluginId in '${packageName}': expected a non-empty string when migrationsExport is declared.`
      );
    }
    const pluginId = rawPluginId.trim();

    const rawNamespace = kinloomMeta['databaseNamespace'];
    if (typeof rawNamespace !== 'string' || rawNamespace.trim().length === 0) {
      throw new CliValidationError(
        `Invalid kinloom.databaseNamespace in '${packageName}': expected a non-empty string when migrationsExport is declared.`
      );
    }
    let databaseNamespace: string;
    try {
      databaseNamespace = assertValidPluginNamespace(rawNamespace);
    } catch (error) {
      throw new CliValidationError(
        `Invalid kinloom.databaseNamespace in '${packageName}': ${error instanceof Error ? error.message : String(error)}`
      );
    }

    const resolvedEntry = resolvePackageMigrationsFile(
      packageDir,
      packageName,
      pkgJson,
      migrationsExport.trim()
    );

    let loadedRaw: unknown;
    try {
      loadedRaw = await import(pathToFileURL(resolvedEntry).href);
    } catch (error) {
      throw new CliValidationError(
        `Failed to load migrations export '${migrationsExport}' from '${packageName}': ${error instanceof Error ? error.message : String(error)}`
      );
    }

    const modRecord = isPlainRecord(loadedRaw) ? loadedRaw : null;
    const payload =
      modRecord && 'migrations' in modRecord
        ? modRecord
        : modRecord && isPlainRecord(modRecord['default'])
          ? modRecord['default']
          : null;
    if (!payload) {
      throw new CliValidationError(
        `Plugin package '${packageName}' migrations export '${migrationsExport}' must export an object containing 'migrations'.`
      );
    }

    if (typeof payload['pluginId'] === 'string' && payload['pluginId'].trim() !== pluginId) {
      throw new CliValidationError(
        `Plugin package '${packageName}' migrations export pluginId '${payload['pluginId']}' does not match manifest pluginId '${pluginId}'.`
      );
    }
    if (
      typeof payload['databaseNamespace'] === 'string' &&
      payload['databaseNamespace'].trim() !== databaseNamespace
    ) {
      throw new CliValidationError(
        `Plugin package '${packageName}' migrations export databaseNamespace '${payload['databaseNamespace']}' does not match manifest databaseNamespace '${databaseNamespace}'.`
      );
    }

    const migrations = parsePluginSqlMigrationsArray(payload['migrations'], packageName);
    try {
      validatePluginMigrations({
        id: pluginId,
        databaseNamespace,
        migrations,
      });
    } catch (error) {
      throw new CliValidationError(
        `Plugin package '${packageName}' failed migration validation: ${error instanceof Error ? error.message : String(error)}`
      );
    }

    manifests.push({
      packageName,
      pluginId,
      databaseNamespace,
      migrationsExport: migrationsExport.trim(),
      packageDir,
    });

    for (const item of migrations) {
      discovered.push({
        pluginId,
        namespace: databaseNamespace,
        version: item.version,
        migrationId: item.id,
        filePath: `${packageName}:${databaseNamespace}/${item.id}`,
        sql: item.sql,
        checksumSha256: await computeMigrationChecksum(item.sql),
        requirements: parseMigrationSchemaRequirements(item.sql, item.version),
        source: 'package',
      });
    }
  }

  return {
    discoveredPackages: manifests.map((m) => m.packageName),
    manifests,
    migrations: discovered,
  };
}
