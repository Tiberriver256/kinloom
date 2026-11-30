#!/usr/bin/env node
/**
 * Packages signed pre-built Cloudflare Worker release artifacts alongside npm tarballs:
 * - kinloom-worker-vX.Y.Z.mjs           (pre-built ESM Worker bundle)
 * - kinloom-migrations-vX.Y.Z.json      (bundled additive D1 SQL migrations with per-file SHA-256)
 * - kinloom-release-manifest-vX.Y.Z.json (machine-readable release manifest with SHA-256 digests)
 * - SHA256SUMS.txt                       (standard sha256sum file covering all release artifacts)
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');

function sha256Hex(bufOrStr) {
  return createHash('sha256').update(bufOrStr).digest('hex');
}

function parseArgs(argv) {
  let version = '';
  let outDir = '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--version' && argv[i + 1]) {
      version = argv[i + 1].replace(/^v/, '');
      i += 1;
    } else if (arg === '--out-dir' && argv[i + 1]) {
      outDir = argv[i + 1];
      i += 1;
    }
  }
  if (!version || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Expected valid SemVer via --version, received "${version}"`);
  }
  if (!outDir) {
    throw new Error('Expected destination directory via --out-dir');
  }
  return { version, outDir: resolve(outDir) };
}

export function packageWorkerRelease({ version, outDir, repoRoot = REPO_ROOT }) {
  const tag = `v${version}`;
  const workerDistEntry = join(repoRoot, 'packages', 'worker', 'dist', 'index.js');
  const migrationsDir = join(repoRoot, 'packages', 'worker', 'migrations');

  if (!existsSync(workerDistEntry)) {
    throw new Error(
      `Built worker entrypoint not found at ${workerDistEntry}. Run "npm run build" before packaging.`
    );
  }
  if (!existsSync(migrationsDir)) {
    throw new Error(`Worker migrations directory not found at ${migrationsDir}.`);
  }

  mkdirSync(outDir, { recursive: true });

  const workerBundleFilename = `kinloom-worker-${tag}.mjs`;
  const workerBundlePath = join(outDir, workerBundleFilename);
  copyFileSync(workerDistEntry, workerBundlePath);
  const workerBundleSha256 = sha256Hex(readFileSync(workerBundlePath));

  const migrationFiles = readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));

  const migrations = migrationFiles.map((name) => {
    const sql = readFileSync(join(migrationsDir, name), 'utf8');
    return {
      name,
      sha256: sha256Hex(sql),
      sql,
    };
  });

  const migrationsFilename = `kinloom-migrations-${tag}.json`;
  const migrationsPath = join(outDir, migrationsFilename);
  const migrationsPayload = `${JSON.stringify({ version, tag, migrations }, null, 2)}\n`;
  writeFileSync(migrationsPath, migrationsPayload, 'utf8');
  const migrationsSha256 = sha256Hex(migrationsPayload);

  const manifestFilename = `kinloom-release-manifest-${tag}.json`;
  const manifestPath = join(outDir, manifestFilename);
  const manifestPayload = `${JSON.stringify(
    {
      schema_version: 1,
      version,
      tag,
      worker_bundle: {
        filename: workerBundleFilename,
        sha256: workerBundleSha256,
      },
      migrations_manifest: {
        filename: migrationsFilename,
        sha256: migrationsSha256,
        names: migrationFiles,
      },
    },
    null,
    2
  )}\n`;
  writeFileSync(manifestPath, manifestPayload, 'utf8');

  const checksumTargets = readdirSync(outDir)
    .filter((name) => name !== 'SHA256SUMS.txt' && !name.endsWith('.intoto.jsonl'))
    .sort((a, b) => a.localeCompare(b));

  const checksumLines = checksumTargets.map((name) => {
    const digest = sha256Hex(readFileSync(join(outDir, name)));
    return `${digest}  ${name}`;
  });
  const checksumsPath = join(outDir, 'SHA256SUMS.txt');
  writeFileSync(checksumsPath, `${checksumLines.join('\n')}\n`, 'utf8');

  return {
    tag,
    version,
    workerBundlePath,
    workerBundleSha256,
    migrationsPath,
    migrationsSha256,
    manifestPath,
    checksumsPath,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const result = packageWorkerRelease(args);
  console.log(
    JSON.stringify(
      {
        tag: result.tag,
        worker_bundle: result.workerBundlePath,
        worker_bundle_sha256: result.workerBundleSha256,
        migrations_manifest: result.migrationsPath,
        release_manifest: result.manifestPath,
        checksums: result.checksumsPath,
      },
      null,
      2
    )
  );
}
