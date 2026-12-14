import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { type KinloomSiteConfig, parseKinloomConfig, type SiteUpdateReleaseInfo } from '@kinloom/core';
import {
  createRecipesServerPlugin,
  FixedClock,
  getSessionCookieName,
  type KinloomServerPlugin,
  MCP_SERVER_PLUGIN_ID,
  RECIPES_PLUGIN_ID,
  SiteUpdateService,
  signSessionToken,
  WEEKLY_DIGEST_PLUGIN_ID,
} from '@kinloom/server';
import { createSyntheticSiteConfig } from '@kinloom/server/testing';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  classifyWorkerServerPlugins,
  createCloudflareWorker,
  ensureSiteUpdateCheckpointsWorkerVersionColumn,
  KINLOOM_WORKER_VERSION,
  loadSiteRuntimeConfig,
  persistSiteRuntimeConfig,
} from '../index.js';
import { buildFallbackSiteConfigFromEnv, createSelfHostedCloudflareWorker } from '../selfHostedEntry.js';
import type { D1Database, KinloomWorkerEnv, R2Bucket, ScheduledController } from '../types.js';
import {
  CLOUDFLARE_WORKERS_SECRET_KEYS,
  CloudflareWorkersSelfUpdateAdapter,
  computeCloudflareAssetHash,
  computeSha256Hex,
  createWebhookSiteUpdateDeployHook,
  DEFAULT_WORKER_COMPATIBILITY_DATE,
  isAllowedReleaseUrl,
  type ReleaseSpaAssetEntry,
  resolveCloudflareWorkersCredentials,
  resolveSiteUpdateDeployHookUrl,
  resolveWorkerCompatibilityDate,
  SITE_UPDATE_SETTINGS_PLUGIN_ID,
  validateAdditiveMigrationSql,
} from './cloudflareWorkersSelfUpdate.js';
import { D1PluginSettingsStore } from './d1PluginSettingsStore.js';
import { D1SiteUpdateAdapter } from './d1SiteUpdateStore.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const MIGRATION_0001 = readFileSync(resolve(THIS_DIR, '../../migrations/0001_initial.sql'), 'utf8');
const MIGRATION_0004 = readFileSync(resolve(THIS_DIR, '../../migrations/0004_plugin_settings.sql'), 'utf8');
const MIGRATION_0009 = readFileSync(resolve(THIS_DIR, '../../migrations/0009_site_updates.sql'), 'utf8');
const MIGRATION_0010 = readFileSync(
  resolve(THIS_DIR, '../../migrations/0010_site_update_runtime.sql'),
  'utf8'
);

const SYNTHETIC_SITE_CONFIG = createSyntheticSiteConfig();

async function applySqlScript(db: D1Database, sqlScript: string): Promise<void> {
  const withoutComments = sqlScript
    .split('\n')
    .map((line) => (line.trimStart().startsWith('--') ? '' : line))
    .join('\n');
  for (const stmt of withoutComments
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await db.prepare(stmt).run();
  }
}

const VALID_PROVENANCE_JSONL = `${JSON.stringify({
  _type: 'https://in-toto.io/Statement/v1',
  predicateType: 'https://slsa.dev/provenance/v1',
  subject: [{ name: 'kinloom-worker-v0.97.1.mjs' }],
})}\n`;

const SAMPLE_WORKER_BUNDLE = 'export default { fetch() { return new Response("kinloom-v0.97.1"); } };\n';

const ADDITIVE_MIGRATION_SQL = `
-- Additive test migration
CREATE TABLE IF NOT EXISTS site_update_smoke_table (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_site_update_smoke_created ON site_update_smoke_table (created_at);
ALTER TABLE site_update_smoke_table ADD COLUMN note TEXT;
`;

function makeController(): ScheduledController {
  return {
    cron: '0 3 * * *',
    scheduledTime: Date.parse('2026-11-29T03:30:00Z'),
    noRetry: vi.fn(),
  };
}

async function buildSampleSpaAssetEntry(
  assetPath: string,
  content: string,
  contentType: string
): Promise<ReleaseSpaAssetEntry> {
  const bytes = new TextEncoder().encode(content);
  const contentBase64 = Buffer.from(bytes).toString('base64');
  const hash = await computeCloudflareAssetHash(contentBase64, assetPath);
  const sha256 = await computeSha256Hex(bytes);
  return {
    path: assetPath,
    hash,
    size: bytes.byteLength,
    content_type: contentType,
    sha256,
    content_base64: contentBase64,
  };
}

describe('CloudflareWorkersSelfUpdateAdapter & scheduled() auto-updates', () => {
  const mf = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response("ok"); } };',
    d1Databases: {
      DB: 'test-cf-self-update-db',
      LEGACY_DB: 'test-cf-legacy-db',
      LEGACY_UPGRADE_DB: 'test-cf-legacy-upgrade-db',
      SELF_HOSTED_DB: 'test-cf-self-hosted-db',
    },
    r2Buckets: ['MEDIA_BUCKET'],
  });

  let db: D1Database;
  let bucket: R2Bucket;

  beforeAll(async () => {
    db = (await mf.getD1Database('DB')) as unknown as D1Database;
    bucket = (await mf.getR2Bucket('MEDIA_BUCKET')) as unknown as R2Bucket;
    await applySqlScript(db, MIGRATION_0001);
    await applySqlScript(db, MIGRATION_0004);
    await applySqlScript(db, MIGRATION_0009);
    await applySqlScript(db, MIGRATION_0010);
  });

  beforeEach(async () => {
    await db.prepare('DELETE FROM site_update_policy').run();
    await db.prepare('DELETE FROM site_update_checkpoints').run();
    await db.prepare('DELETE FROM site_update_runs').run();
    await db.prepare('DELETE FROM plugin_setting_secrets').run();
    await db.prepare('DELETE FROM site_runtime_config').run();
    await db.prepare('DROP TABLE IF EXISTS site_update_smoke_table').run();
  });

  afterAll(async () => {
    await mf.dispose();
  });

  it('resolves Cloudflare Workers credentials and deploy hook URLs from encrypted plugin_setting_secrets with env fallback', async () => {
    const settingsStore = new D1PluginSettingsStore(db);

    expect(await resolveCloudflareWorkersCredentials({}, settingsStore)).toBeNull();
    expect(await resolveSiteUpdateDeployHookUrl({}, settingsStore)).toBeNull();
    expect(
      await resolveSiteUpdateDeployHookUrl(
        { KINLOOM_DEPLOY_HOOK_URL: 'http://insecure.example.com/hook' },
        settingsStore
      )
    ).toBeNull();
    expect(
      await resolveSiteUpdateDeployHookUrl({ KINLOOM_DEPLOY_HOOK_URL: ':::invalid-url' }, settingsStore)
    ).toBeNull();
    expect(isAllowedReleaseUrl('not-a-url')).toBe(false);
    expect(DEFAULT_WORKER_COMPATIBILITY_DATE).toBe('2026-03-24');
    expect(resolveWorkerCompatibilityDate(undefined)).toBe('2026-03-24');
    expect(resolveWorkerCompatibilityDate('2025-09-01')).toBe('2026-03-24');
    expect(resolveWorkerCompatibilityDate('2026-08-06')).toBe('2026-08-06');

    // Env-only credentials & deploy hook URL
    const fromEnv = await resolveCloudflareWorkersCredentials(
      {
        CLOUDFLARE_ACCOUNT_ID: 'acc_env',
        CLOUDFLARE_WORKER_SCRIPT_NAME: 'kinloom-env',
        CLOUDFLARE_WORKERS_API_TOKEN: 'tok_env',
      },
      settingsStore
    );
    expect(fromEnv).toEqual({
      accountId: 'acc_env',
      scriptName: 'kinloom-env',
      apiToken: 'tok_env',
    });
    expect(
      await resolveSiteUpdateDeployHookUrl(
        { KINLOOM_DEPLOY_HOOK_URL: 'https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/env1' },
        settingsStore
      )
    ).toBe('https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/env1');

    // Encrypted plugin_setting_secrets override env
    await settingsStore.savePluginSettings({
      pluginId: SITE_UPDATE_SETTINGS_PLUGIN_ID,
      values: {},
      secretMutations: [
        { key: CLOUDFLARE_WORKERS_SECRET_KEYS.accountId, action: 'set', value: 'acc_secret' },
        { key: CLOUDFLARE_WORKERS_SECRET_KEYS.scriptName, action: 'set', value: 'kinloom-secret' },
        { key: CLOUDFLARE_WORKERS_SECRET_KEYS.apiToken, action: 'set', value: 'tok_secret' },
        {
          key: CLOUDFLARE_WORKERS_SECRET_KEYS.deployHookUrl,
          action: 'set',
          value: 'https://hooks.example.com/secret-deploy',
        },
      ],
      updatedBy: 'admin@example.com',
      updatedAt: '2026-11-29T03:00:00Z',
    });

    const fromSecrets = await resolveCloudflareWorkersCredentials(
      {
        CLOUDFLARE_ACCOUNT_ID: 'acc_env',
        CLOUDFLARE_WORKER_SCRIPT_NAME: 'kinloom-env',
        CLOUDFLARE_WORKERS_API_TOKEN: 'tok_env',
      },
      settingsStore
    );
    expect(fromSecrets).toEqual({
      accountId: 'acc_secret',
      scriptName: 'kinloom-secret',
      apiToken: 'tok_secret',
    });
    expect(
      await resolveSiteUpdateDeployHookUrl(
        { KINLOOM_DEPLOY_HOOK_URL: 'https://hooks.example.com/env-deploy' },
        settingsStore
      )
    ).toBe('https://hooks.example.com/secret-deploy');
  });

  it('executes full 1-click happy path: verify -> checkpoint (worker_version_id) -> additive migrate -> Versions upload & promote -> /api/health -> 1-click restore', async () => {
    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));
    const bundleSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);
    const migSha = await computeSha256Hex(ADDITIVE_MIGRATION_SQL);

    const apiCalls: Array<{ method: string; url: string; body?: unknown }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      apiCalls.push({ method, url });

      if (url.includes('api.github.com/repos/Tiberriver256/kinloom/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v0.97.1',
            name: 'Kinloom v0.97.1',
            body: '- Self-update support',
            published_at: '2026-11-29T03:00:00Z',
            html_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.97.1',
            assets: [
              {
                name: 'kinloom-v0.97.1.intoto.jsonl',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-v0.97.1.intoto.jsonl',
              },
              {
                name: 'kinloom-worker-v0.97.1.mjs',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-worker-v0.97.1.mjs',
              },
              {
                name: 'kinloom-migrations-v0.97.1.json',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-migrations-v0.97.1.json',
              },
              {
                name: 'kinloom-release-manifest-v0.97.1.json',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-release-manifest-v0.97.1.json',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url.endsWith('kinloom-release-manifest-v0.97.1.json')) {
        return new Response(
          JSON.stringify({
            schema_version: 1,
            version: '0.97.1',
            tag: 'v0.97.1',
            worker_bundle: { filename: 'kinloom-worker-v0.97.1.mjs', sha256: bundleSha },
            migrations_manifest: {
              filename: 'kinloom-migrations-v0.97.1.json',
              sha256: migSha,
              names: ['0009_site_updates.sql', '0010_site_update_runtime.sql', '0011_smoke_additive.sql'],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url.endsWith('kinloom-migrations-v0.97.1.json')) {
        return new Response(
          JSON.stringify({
            version: '0.97.1',
            tag: 'v0.97.1',
            migrations: [{ name: '0011_smoke_additive.sql', sha256: migSha, sql: ADDITIVE_MIGRATION_SQL }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url.endsWith('.intoto.jsonl')) {
        return new Response(VALID_PROVENANCE_JSONL, { status: 200 });
      }

      if (url.endsWith('kinloom-worker-v0.97.1.mjs')) {
        return new Response(SAMPLE_WORKER_BUNDLE, { status: 200 });
      }

      if (method === 'GET' && url.endsWith('/workers/scripts/kinloom-site/deployments')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              deployments: [
                {
                  id: 'dep_prev_001',
                  versions: [
                    { version_id: 'ver_canary_10', percentage: 10 },
                    { version_id: 'ver_prev_001', percentage: 90 },
                  ],
                },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (method === 'POST' && url.endsWith('/workers/scripts/kinloom-site/versions')) {
        const form = init?.body as FormData;
        expect(form).toBeInstanceOf(FormData);
        const metadataBlob = form.get('metadata') as Blob;
        const metadata = JSON.parse(await metadataBlob.text()) as {
          keep_bindings: string[];
          keep_assets?: boolean;
          compatibility_date: string;
        };
        expect(metadata.compatibility_date).toBe('2026-03-24');
        expect(metadata.keep_assets).toBe(true);
        expect(metadata.keep_bindings).toContain('assets');
        expect(metadata.keep_bindings).toContain('d1');
        expect(metadata.keep_bindings).toContain('r2_bucket');
        expect(metadata.keep_bindings).toContain('secret_text');
        return new Response(JSON.stringify({ success: true, result: { id: 'ver_new_002' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (method === 'POST' && url.endsWith('/workers/scripts/kinloom-site/deployments')) {
        const body = JSON.parse(String(init?.body)) as { versions: Array<{ version_id: string }> };
        apiCalls[apiCalls.length - 1]!.body = body;
        return new Response(
          JSON.stringify({
            success: true,
            result: { id: `dep_for_${body.versions[0]?.version_id}` },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url === 'https://archive.example.com/api/health') {
        return new Response(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`);
    };

    const selfUpdate = new CloudflareWorkersSelfUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.97.0',
      credentials: { accountId: 'acc_123', scriptName: 'kinloom-site', apiToken: 'tok_secret' },
      healthCheckOrigin: 'https://archive.example.com',
      fetchImpl: mockFetch,
    });

    const adapter = new D1SiteUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.97.0',
      fetchImpl: mockFetch,
      deployHook: selfUpdate,
    });

    const service = new SiteUpdateService(adapter, clock);
    const checked = await service.checkForUpdates();
    expect(checked.available_release?.version).toBe('0.97.1');
    expect(checked.available_release?.sha256).toBe(bundleSha);
    expect(checked.available_release?.requires_migrations).toEqual(['0011_smoke_additive.sql']);

    const applied = await service.applyUpdate(
      { target_version: '0.97.1', create_backup: true, confirm_major_upgrade: false },
      'admin@example.com'
    );

    expect(applied.run.status).toBe('succeeded');
    expect(applied.run.steps.map((s) => `${s.step}:${s.status}`)).toEqual([
      'preflight:pass',
      'verify:pass',
      'backup:pass',
      'migrate:pass',
      'apply:pass',
      'health_check:pass',
    ]);

    // Verify additive D1 migration actually created the new table
    const tableCheck = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'site_update_smoke_table'")
      .first<{ name: string }>();
    expect(tableCheck?.name).toBe('site_update_smoke_table');

    // Verify checkpoint recorded worker_version_id in both D1 and R2
    const cp = applied.status.checkpoints[0]!;
    expect(cp.worker_version_id).toBe('ver_prev_001');
    const r2Snapshot = JSON.parse(
      await (await bucket.get(cp.backup_ref.replace(/^r2:\/\//, '')))!.text()
    ) as { worker_version_id: string };
    expect(r2Snapshot.worker_version_id).toBe('ver_prev_001');

    // Verify promoted version was ver_new_002
    const deployPosts = apiCalls.filter((c) => c.method === 'POST' && c.url.endsWith('/deployments'));
    expect(deployPosts).toHaveLength(1);
    expect(
      (deployPosts[0]!.body as { versions: Array<{ version_id: string }> }).versions[0]?.version_id
    ).toBe('ver_new_002');

    // 1-click Restore redeploys ver_prev_001 cleanly
    const restored = await service.rollback(
      { checkpoint_id: cp.checkpoint_id, restore_data_snapshot: false },
      'admin@example.com'
    );
    expect(restored.run.kind).toBe('rollback');
    expect(restored.run.status).toBe('succeeded');
    expect(restored.run.steps[0]?.detail).toContain('ver_prev_001');

    const deployPostsAfterRollback = apiCalls.filter(
      (c) => c.method === 'POST' && c.url.endsWith('/deployments')
    );
    expect(deployPostsAfterRollback).toHaveLength(2);
    expect(
      (deployPostsAfterRollback[1]!.body as { versions: Array<{ version_id: string }> }).versions[0]
        ?.version_id
    ).toBe('ver_prev_001');
  });

  it('uploads SPA assets via /assets-upload-session + /workers/assets/upload?base64=true with run_worker_first: true, preserves site_runtime_config, and heals 0.95.x-0.97.x worker_version_id', async () => {
    const legacyUpgradeDb = (await mf.getD1Database('LEGACY_UPGRADE_DB')) as unknown as D1Database;
    await applySqlScript(legacyUpgradeDb, MIGRATION_0001);
    await applySqlScript(legacyUpgradeDb, MIGRATION_0004);
    // Simulate a 0.95.x-0.97.x database where 0009_site_updates.sql lacked worker_version_id and 0010 was not yet applied
    await legacyUpgradeDb
      .prepare(
        `CREATE TABLE IF NOT EXISTS site_update_policy (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          mode TEXT NOT NULL DEFAULT 'patch_only',
          channel TEXT NOT NULL DEFAULT 'stable',
          auto_backup_before_update INTEGER NOT NULL DEFAULT 1,
          auto_rollback_on_health_failure INTEGER NOT NULL DEFAULT 1,
          maintenance_window_utc TEXT,
          updated_at TEXT,
          updated_by TEXT
        )`
      )
      .run();
    await legacyUpgradeDb
      .prepare(
        `CREATE TABLE IF NOT EXISTS site_update_checkpoints (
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
    await legacyUpgradeDb
      .prepare(
        `CREATE TABLE IF NOT EXISTS site_update_runs (
          run_id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          status TEXT NOT NULL,
          from_version TEXT NOT NULL,
          to_version TEXT NOT NULL,
          triggered_by TEXT NOT NULL,
          trigger_source TEXT NOT NULL,
          started_at TEXT NOT NULL,
          completed_at TEXT NOT NULL,
          checkpoint_id TEXT,
          error_message TEXT,
          steps_json TEXT NOT NULL
        )`
      )
      .run();

    const customSiteConfig: KinloomSiteConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Hawthorne Family Archive',
        familyName: 'Hawthorne',
        gedcomSourceName: 'HAWTHORNE_ARCHIVE',
        description: 'Private Hawthorne family history archive.',
      },
      theme: { accent: '#3B5998' },
      defaultBranchId: 'hawthorne',
      branches: [
        {
          id: 'hawthorne',
          label: 'Hawthorne Line',
          surnames: ['Hawthorne'],
          lineageGroups: ['pivot_ancestor', 'ancestor', 'descendant'],
          supportsDirectMode: true,
        },
      ],
    });

    const indexEntry = await buildSampleSpaAssetEntry(
      '/index.html',
      '<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/app.js"></script></body></html>',
      'text/html; charset=utf-8'
    );
    const jsEntry = await buildSampleSpaAssetEntry(
      '/assets/app.js',
      'console.log("kinloom-spa-v0.99.1");',
      'text/javascript; charset=utf-8'
    );
    const extensionlessEntry = await buildSampleSpaAssetEntry(
      '/NOTICE',
      'Kinloom MIT License',
      'text/plain; charset=utf-8'
    );
    const spaManifestText = `${JSON.stringify({
      schema_version: 1,
      version: '0.99.1',
      tag: 'v0.99.1',
      files: [indexEntry, jsEntry, extensionlessEntry],
    })}\n`;
    const spaManifestSha = await computeSha256Hex(spaManifestText);
    const bundleSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);
    const mig0010Sha = await computeSha256Hex(MIGRATION_0010);

    let capturedSessionManifest: Record<string, { hash: string; size: number }> | null = null;
    const capturedBucketAuthHeaders: string[] = [];
    const capturedBucketParts: Array<{ key: string; type: string; text: string }> = [];
    const capturedVersionMetadataList: Array<{ keep_bindings?: string[]; assets?: unknown }> = [];
    let bucketsResponseMode: 'two_buckets' | 'zero_buckets' = 'two_buckets';
    let bucketUploadCount = 0;

    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('api.github.com/repos/Tiberriver256/kinloom/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v0.99.1',
            name: 'Kinloom v0.99.1',
            published_at: '2026-11-29T03:00:00Z',
            html_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.99.1',
            assets: [
              {
                name: 'kinloom-v0.99.1.intoto.jsonl',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.1/kinloom-v0.99.1.intoto.jsonl',
              },
              {
                name: 'kinloom-worker-v0.99.1.mjs',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.1/kinloom-worker-v0.99.1.mjs',
              },
              {
                name: 'kinloom-spa-assets-v0.99.1.json',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.1/kinloom-spa-assets-v0.99.1.json',
              },
              {
                name: 'kinloom-migrations-v0.99.1.json',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.1/kinloom-migrations-v0.99.1.json',
              },
              {
                name: 'kinloom-release-manifest-v0.99.1.json',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.1/kinloom-release-manifest-v0.99.1.json',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url.endsWith('kinloom-release-manifest-v0.99.1.json')) {
        return new Response(
          JSON.stringify({
            schema_version: 1,
            version: '0.99.1',
            tag: 'v0.99.1',
            worker_bundle: { filename: 'kinloom-worker-v0.99.1.mjs', sha256: bundleSha },
            spa_assets_bundle: {
              filename: 'kinloom-spa-assets-v0.99.1.json',
              sha256: spaManifestSha,
              file_count: 3,
            },
            migrations_manifest: {
              filename: 'kinloom-migrations-v0.99.1.json',
              sha256: mig0010Sha,
              names: ['0009_site_updates.sql', '0010_site_update_runtime.sql'],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url.endsWith('kinloom-migrations-v0.99.1.json')) {
        return new Response(
          JSON.stringify({
            version: '0.99.1',
            tag: 'v0.99.1',
            migrations: [{ name: '0010_site_update_runtime.sql', sha256: mig0010Sha, sql: MIGRATION_0010 }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url.endsWith('.intoto.jsonl')) {
        return new Response(VALID_PROVENANCE_JSONL, { status: 200 });
      }
      if (url.endsWith('kinloom-worker-v0.99.1.mjs')) {
        return new Response(SAMPLE_WORKER_BUNDLE, { status: 200 });
      }
      if (url.endsWith('kinloom-spa-assets-v0.99.1.json')) {
        return new Response(spaManifestText, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (method === 'GET' && url.endsWith('/workers/scripts/hawthorne-archive/deployments')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              deployments: [{ id: 'dep_097', versions: [{ version_id: 'ver_097_legacy', percentage: 100 }] }],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (
        method === 'POST' &&
        url.endsWith('/accounts/acc_hawthorne/workers/scripts/hawthorne-archive/assets-upload-session')
      ) {
        const body = JSON.parse(String(init?.body)) as {
          manifest: Record<string, { hash: string; size: number }>;
        };
        capturedSessionManifest = body.manifest;
        const buckets =
          bucketsResponseMode === 'two_buckets'
            ? [[indexEntry.hash], [], [jsEntry.hash, extensionlessEntry.hash]]
            : [];
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              jwt: bucketsResponseMode === 'two_buckets' ? 'jwt_upload_session_1' : 'jwt_already_cached',
              buckets,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (method === 'POST' && url.endsWith('/accounts/acc_hawthorne/workers/assets/upload?base64=true')) {
        bucketUploadCount += 1;
        const headers = new Headers(init?.headers);
        capturedBucketAuthHeaders.push(headers.get('authorization') ?? '');
        const form = init?.body as FormData;
        for (const [key, val] of form.entries()) {
          const blob = val as Blob;
          capturedBucketParts.push({
            key,
            type: blob.type,
            text: await blob.text(),
          });
        }
        const isLastBucket = bucketUploadCount === 2;
        return new Response(
          JSON.stringify({
            success: true,
            result: isLastBucket ? { jwt: 'jwt_completion_final' } : {},
          }),
          { status: 201, headers: { 'content-type': 'application/json' } }
        );
      }

      if (method === 'POST' && url.endsWith('/workers/scripts/hawthorne-archive/versions')) {
        // Verify site_runtime_config was persisted BEFORE /versions upload!
        const persistedBeforeUpload = await loadSiteRuntimeConfig(legacyUpgradeDb);
        expect(persistedBeforeUpload?.siteConfig.site.title).toBe('Hawthorne Family Archive');
        expect(persistedBeforeUpload?.workerOptions.enabledBuiltinPluginIds).toEqual([RECIPES_PLUGIN_ID]);

        const form = init?.body as FormData;
        const metadataBlob = form.get('metadata') as Blob;
        capturedVersionMetadataList.push(
          JSON.parse(await metadataBlob.text()) as {
            keep_bindings?: string[];
            assets?: unknown;
          }
        );
        return new Response(JSON.stringify({ success: true, result: { id: 'ver_0991_spa' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (method === 'POST' && url.endsWith('/workers/scripts/hawthorne-archive/deployments')) {
        return new Response(JSON.stringify({ success: true, result: { id: 'dep_0991' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url === 'https://hawthorne.archive.example/api/health') {
        return new Response(JSON.stringify({ ok: true, status: 'ok', version: '0.99.1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`);
    };

    const selfUpdate = new CloudflareWorkersSelfUpdateAdapter({
      db: legacyUpgradeDb,
      bucket,
      clock,
      currentVersion: '0.99.0',
      credentials: {
        accountId: 'acc_hawthorne',
        scriptName: 'hawthorne-archive',
        apiToken: 'tok_cf_api',
      },
      healthCheckOrigin: 'https://hawthorne.archive.example',
      compatibilityDate: '2026-08-06',
      siteConfig: customSiteConfig,
      persistedWorkerOptions: {
        archiveMode: 'private',
        enabledBuiltinPluginIds: [RECIPES_PLUGIN_ID],
      },
      fetchImpl: mockFetch,
    });

    const adapter = new D1SiteUpdateAdapter({
      db: legacyUpgradeDb,
      bucket,
      clock,
      currentVersion: '0.99.0',
      fetchImpl: mockFetch,
      deployHook: selfUpdate,
    });

    const service = new SiteUpdateService(adapter, clock);
    const checked = await service.checkForUpdates();
    expect(checked.available_release?.spa_assets_sha256).toBe(spaManifestSha);
    expect(checked.available_release?.requires_migrations).toEqual(['0010_site_update_runtime.sql']);

    const applied = await service.applyUpdate(
      { target_version: '0.99.1', create_backup: true, confirm_major_upgrade: false },
      'steward@archive.example'
    );
    expect(applied.run.status).toBe('succeeded');

    // 1) Legacy 0.95.x-0.97.x site_update_checkpoints gained worker_version_id and stored ver_097_legacy
    expect(applied.status.checkpoints[0]?.worker_version_id).toBe('ver_097_legacy');
    const listedLegacyCps = await adapter.listCheckpoints();
    expect(listedLegacyCps[0]?.worker_version_id).toBe('ver_097_legacy');

    // 2) /assets-upload-session received exact 32-hex hashes and byte sizes
    expect(capturedSessionManifest).toEqual({
      '/index.html': { hash: indexEntry.hash, size: indexEntry.size },
      '/assets/app.js': { hash: jsEntry.hash, size: jsEntry.size },
      '/NOTICE': { hash: extensionlessEntry.hash, size: extensionlessEntry.size },
    });

    // 3) /workers/assets/upload?base64=true used Bearer <sessionJwt> and multipart keys == 32-hex hashes
    expect(bucketUploadCount).toBe(2);
    expect(capturedBucketAuthHeaders).toEqual(['Bearer jwt_upload_session_1', 'Bearer jwt_upload_session_1']);
    expect(capturedBucketParts).toEqual([
      { key: indexEntry.hash, type: 'text/html; charset=utf-8', text: indexEntry.content_base64 },
      { key: jsEntry.hash, type: 'text/javascript; charset=utf-8', text: jsEntry.content_base64 },
      {
        key: extensionlessEntry.hash,
        type: 'text/plain; charset=utf-8',
        text: extensionlessEntry.content_base64,
      },
    ]);

    // 4) /versions metadata preserves run_worker_first: true + ASSETS binding and omits 'assets' from keep_bindings
    expect(capturedVersionMetadataList.at(-1)).toMatchObject({
      main_module: 'kinloom-worker.mjs',
      compatibility_date: '2026-08-06',
      bindings: [{ type: 'assets', name: 'ASSETS' }],
      assets: {
        jwt: 'jwt_completion_final',
        config: {
          run_worker_first: true,
          not_found_handling: 'single-page-application',
        },
      },
    });
    const keepBindings = capturedVersionMetadataList.at(-1)?.keep_bindings ?? [];
    expect(keepBindings).not.toContain('assets');
    expect(keepBindings).toContain('d1');
    expect(keepBindings).toContain('r2_bucket');
    expect(keepBindings).toContain('browser');

    // 5) Fast-path when buckets: [] skips /workers/assets/upload and uses sessionJwt directly as completionJwt
    bucketsResponseMode = 'zero_buckets';
    bucketUploadCount = 0;
    const directRes = await selfUpdate.applyRelease({
      release: checked.available_release!,
      checkpoint: null,
    });
    expect(directRes.ok).toBe(true);
    expect(bucketUploadCount).toBe(0);
    expect(capturedVersionMetadataList.at(-1)?.assets).toEqual({
      jwt: 'jwt_already_cached',
      config: { run_worker_first: true, not_found_handling: 'single-page-application' },
    });

    // 6) Self-hosted Worker runtime boots against legacyUpgradeDb and preserves Hawthorne siteConfig + recipes plugin!
    const selfHosted = createSelfHostedCloudflareWorker({ clock });
    const envAfterUpgrade: KinloomWorkerEnv = {
      DB: legacyUpgradeDb,
      MEDIA_BUCKET: bucket,
      SESSION_SECRET: 'kinloom-self-hosted-session-secret-32chars',
    };
    const healthAfter = await selfHosted.fetch(
      new Request('https://hawthorne.archive.example/api/health'),
      envAfterUpgrade
    );
    expect(healthAfter.status).toBe(200);
    expect(await healthAfter.json()).toMatchObject({ ok: true, status: 'ok' });

    // Unauthenticated private GET /api/site-config exposes Hawthorne title & theme while redacting private branches
    const anonConfigRes = await selfHosted.fetch(
      new Request('https://hawthorne.archive.example/api/site-config'),
      envAfterUpgrade
    );
    expect(anonConfigRes.status).toBe(200);
    const anonConfigJson = (await anonConfigRes.json()) as {
      siteConfig: KinloomSiteConfig;
      mode: string;
      authenticated: boolean;
      enabledServerPlugins: string[];
    };
    expect(anonConfigJson.siteConfig.site.title).toBe('Hawthorne Family Archive');
    expect(anonConfigJson.siteConfig.theme?.accent).toBe('#3B5998');
    expect(anonConfigJson.siteConfig.branches).toEqual([]);
    expect(anonConfigJson.authenticated).toBe(false);
    expect(anonConfigJson.enabledServerPlugins).toEqual([
      RECIPES_PLUGIN_ID,
      MCP_SERVER_PLUGIN_ID,
      WEEKLY_DIGEST_PLUGIN_ID,
    ]);

    // Authenticated user receives full siteConfig including branches
    await legacyUpgradeDb
      .prepare(
        'INSERT INTO users (email, display_name, role, added_by, added_at, last_login_at) VALUES (?, ?, ?, ?, ?, NULL)'
      )
      .bind('steward@archive.example', 'Hawthorne Steward', 'admin', 'bootstrap', clock.nowIso())
      .run();
    const sessionTok = await signSessionToken({
      secret: envAfterUpgrade.SESSION_SECRET,
      clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: 'steward@archive.example',
        display_name: 'Hawthorne Steward',
        role: 'admin',
      },
    });
    const authConfigRes = await selfHosted.fetch(
      new Request('https://hawthorne.archive.example/api/site-config', {
        headers: { cookie: `${getSessionCookieName(true)}=${sessionTok}` },
      }),
      envAfterUpgrade
    );
    const authConfigJson = (await authConfigRes.json()) as {
      siteConfig: KinloomSiteConfig;
      authenticated: boolean;
    };
    expect(authConfigJson.authenticated).toBe(true);
    expect(authConfigJson.siteConfig.branches).toHaveLength(1);
    expect(authConfigJson.siteConfig.branches[0]?.id).toBe('hawthorne');
  });

  it('blocks generic overwrite when custom non-builtin server plugins are registered unless siteUpdateDeployHook or KINLOOM_DEPLOY_HOOK_URL is configured', async () => {
    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));
    const customPlugin: KinloomServerPlugin = {
      id: 'family-custom-gedcom-sync',
      name: 'Custom GEDCOM Sync',
      version: '1.0.0',
      routes: [
        {
          method: 'GET',
          pathPrefix: '/api/plugins/custom-gedcom',
          minRole: 'admin',
          async handle() {
            return new Response('custom ok');
          },
        },
      ],
    };

    const classified = classifyWorkerServerPlugins([createRecipesServerPlugin(), customPlugin]);
    expect(classified).toEqual({
      enabledBuiltinPluginIds: [RECIPES_PLUGIN_ID],
      customServerPluginIds: ['family-custom-gedcom-sync'],
    });

    const nextPatchVersion = `${KINLOOM_WORKER_VERSION.split('.').slice(0, 2).join('.')}.${Number(KINLOOM_WORKER_VERSION.split('.')[2]) + 1}`;
    const nextTag = `v${nextPatchVersion}`;
    const bundleSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);
    let versionsUploaded = false;
    let webhookPayloads: Array<Record<string, unknown>> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('api.github.com/repos/Tiberriver256/kinloom/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: nextTag,
            name: `Kinloom ${nextTag}`,
            published_at: '2026-11-29T03:00:00Z',
            html_url: `https://github.com/Tiberriver256/kinloom/releases/tag/${nextTag}`,
            assets: [
              {
                name: `kinloom-${nextTag}.intoto.jsonl`,
                browser_download_url: `https://github.com/Tiberriver256/kinloom/releases/download/${nextTag}/kinloom-${nextTag}.intoto.jsonl`,
              },
              {
                name: `kinloom-worker-${nextTag}.mjs`,
                browser_download_url: `https://github.com/Tiberriver256/kinloom/releases/download/${nextTag}/kinloom-worker-${nextTag}.mjs`,
              },
              {
                name: `kinloom-release-manifest-${nextTag}.json`,
                browser_download_url: `https://github.com/Tiberriver256/kinloom/releases/download/${nextTag}/kinloom-release-manifest-${nextTag}.json`,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith(`kinloom-release-manifest-${nextTag}.json`)) {
        return new Response(
          JSON.stringify({
            worker_bundle: { filename: `kinloom-worker-${nextTag}.mjs`, sha256: bundleSha },
            migrations_manifest: { names: [] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (method === 'GET' && url.endsWith('/deployments')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: { deployments: [{ versions: [{ version_id: 'ver_custom_prev', percentage: 100 }] }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (method === 'POST' && url.endsWith('/versions')) {
        versionsUploaded = true;
        return new Response(JSON.stringify({ success: true, result: { id: 'ver_bad' } }), { status: 200 });
      }
      if (url === 'https://hooks.example.com/rebuild-worker') {
        webhookPayloads.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url === 'https://archive.example.com/api/health') {
        return new Response(JSON.stringify({ ok: true, status: 'ok' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    };

    await db
      .prepare(
        'INSERT OR REPLACE INTO users (email, display_name, role, added_by, added_at, last_login_at) VALUES (?, ?, ?, ?, ?, NULL)'
      )
      .bind('admin@archive.example', 'Admin', 'admin', 'bootstrap', clock.nowIso())
      .run();
    const sessionSecret = 'test-session-secret-32-chars-minimum';
    const adminToken = await signSessionToken({
      secret: sessionSecret,
      clock,
      ttlSeconds: 3600,
      payload: { kind: 'user', email: 'admin@archive.example', display_name: 'Admin', role: 'admin' },
    });
    const adminCookie = `${getSessionCookieName(true)}=${adminToken}`;

    const customWorker = createCloudflareWorker({
      siteConfig: SYNTHETIC_SITE_CONFIG,
      plugins: [createRecipesServerPlugin(), customPlugin],
      clock,
      siteUpdateFetch: mockFetch,
    });

    const baseEnv: KinloomWorkerEnv = {
      DB: db,
      MEDIA_BUCKET: bucket,
      SESSION_SECRET: sessionSecret,
      CLOUDFLARE_ACCOUNT_ID: 'acc_custom',
      CLOUDFLARE_WORKER_SCRIPT_NAME: 'custom-site',
      CLOUDFLARE_WORKERS_API_TOKEN: 'tok_custom',
      SITE_ORIGIN: 'https://archive.example.com',
    };

    // 1) Without deploy hook: preflight reports failing custom_plugins_guard and blocks generic overwrite
    const statusRes = await customWorker.fetch(
      new Request('https://archive.example.com/api/admin/updates', {
        headers: { cookie: adminCookie },
      }),
      baseEnv
    );
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as {
      preflight_checks: Array<{ id: string; status: string; detail: string }>;
    };
    const guardCheck = statusBody.preflight_checks.find((c) => c.id === 'custom_plugins_guard');
    expect(guardCheck?.status).toBe('fail');
    expect(guardCheck?.detail).toContain('family-custom-gedcom-sync');

    // Direct adapter guard also blocks applyRelease
    const directGuardAdapter = new CloudflareWorkersSelfUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.99.0',
      credentials: { accountId: 'acc_1', scriptName: 's_1', apiToken: 'tok_1' },
      healthCheckOrigin: 'https://archive.example.com',
      customServerPluginIds: ['family-custom-gedcom-sync'],
      fetchImpl: mockFetch,
    });
    const blockedDirect = await directGuardAdapter.applyRelease({
      release: {
        version: nextPatchVersion,
        tag: nextTag,
        published_at: '2026-11-29T03:00:00Z',
        bump_kind: 'patch',
        summary: 'Patch',
        highlights: [],
        sha256: bundleSha,
        provenance_url: `https://github.com/Tiberriver256/kinloom/releases/download/${nextTag}/kinloom-${nextTag}.intoto.jsonl`,
        release_url: `https://github.com/Tiberriver256/kinloom/releases/tag/${nextTag}`,
        requires_migrations: [],
        breaking_notes: null,
      },
      checkpoint: null,
    });
    expect(blockedDirect.ok).toBe(false);
    expect(blockedDirect.detail).toContain('family-custom-gedcom-sync');
    expect(versionsUploaded).toBe(false);

    // 2) With KINLOOM_DEPLOY_HOOK_URL (Option A escape hatch): preflight passes and triggers repo build webhook!
    await db
      .prepare(
        `INSERT INTO site_update_policy (id, mode, channel, auto_backup_before_update, auto_rollback_on_health_failure, maintenance_window_utc)
         VALUES (1, 'patch_only', 'stable', 1, 1, '03:00-05:00')`
      )
      .run();
    webhookPayloads = [];
    await customWorker.scheduled!(makeController(), {
      ...baseEnv,
      KINLOOM_DEPLOY_HOOK_URL: 'https://hooks.example.com/rebuild-worker',
    });
    expect(versionsUploaded).toBe(false);
    expect(webhookPayloads).toHaveLength(1);
    expect(webhookPayloads[0]).toMatchObject({
      event: 'kinloom.site_update',
      version: nextPatchVersion,
      tag: nextTag,
    });
  });

  it('rejects tampered SHA-256 bundle, missing digest/provenance, and destructive migrations before uploading', async () => {
    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));
    const validSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);
    let uploadCalled = false;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/versions')) {
        uploadCalled = true;
      }
      if (url.endsWith('.intoto.jsonl')) {
        return new Response(VALID_PROVENANCE_JSONL, { status: 200 });
      }
      if (url.endsWith('kinloom-worker-v0.97.1.mjs')) {
        return new Response('export default { fetch() { return new Response("TAMPERED"); } };', {
          status: 200,
        });
      }
      if (url.endsWith('kinloom-migrations-v0.97.1.json')) {
        const badSql = 'DROP TABLE entities;';
        const badSha = await computeSha256Hex(badSql);
        return new Response(
          JSON.stringify({
            version: '0.97.1',
            tag: 'v0.97.1',
            migrations: [{ name: '0010_bad.sql', sha256: badSha, sql: badSql }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404, statusText: String(init?.method ?? 'GET') });
    };

    const selfUpdate = new CloudflareWorkersSelfUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.97.0',
      credentials: { accountId: 'acc_123', scriptName: 'kinloom-site', apiToken: 'tok_secret' },
      healthCheckOrigin: 'https://archive.example.com',
      fetchImpl: mockFetch,
    });

    const baseRelease: SiteUpdateReleaseInfo = {
      version: '0.97.1',
      tag: 'v0.97.1',
      published_at: '2026-11-29T03:00:00Z',
      bump_kind: 'patch',
      summary: 'Patch',
      highlights: [],
      sha256: validSha,
      provenance_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-v0.97.1.intoto.jsonl',
      release_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.97.1',
      bundle_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-worker-v0.97.1.mjs',
      migrations_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-migrations-v0.97.1.json',
      requires_migrations: [],
      breaking_notes: null,
    };

    // SHA-256 mismatch rejects before upload
    const tampered = await selfUpdate.applyRelease({ release: baseRelease, checkpoint: null });
    expect(tampered.ok).toBe(false);
    expect(tampered.detail).toContain('SHA-256 checksum mismatch');
    expect(uploadCalled).toBe(false);

    // Pre-safety rollback attack rejected
    const downgrade = await selfUpdate.applyRelease({
      release: { ...baseRelease, version: '0.96.0', tag: 'v0.96.0' },
      checkpoint: null,
    });
    expect(downgrade.ok).toBe(false);
    expect(downgrade.detail).toContain('rollback attack blocked');

    // Missing SHA-256 rejected
    const noSha = await selfUpdate.applyRelease({
      release: { ...baseRelease, sha256: null },
      checkpoint: null,
    });
    expect(noSha.ok).toBe(false);
    expect(noSha.detail).toContain('missing a required SHA-256');

    // Missing provenance URL rejected
    const noProv = await selfUpdate.applyRelease({
      release: { ...baseRelease, provenance_url: null },
      checkpoint: null,
    });
    expect(noProv.ok).toBe(false);
    expect(noProv.detail).toContain('SLSA provenance');

    // Destructive migration rejected
    const badMig = await selfUpdate.runMigrations({
      migrations: ['0010_bad.sql'],
      release: baseRelease,
    });
    expect(badMig.ok).toBe(false);
    expect(badMig.detail).toContain('non-additive SQL');

    // Validate SQL helper edge cases
    expect(validateAdditiveMigrationSql('-- only comments\n').ok).toBe(false);
    expect(validateAdditiveMigrationSql('CREATE TABLE foo (id TEXT);').ok).toBe(false);
  });

  it('automatically rolls back to previous Worker Version ID when /api/health fails and logs every step in site_update_runs', async () => {
    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));
    const bundleSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);
    const promotedVersionIds: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('api.github.com/repos/Tiberriver256/kinloom/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v0.97.1',
            name: 'Kinloom v0.97.1',
            published_at: '2026-11-29T03:00:00Z',
            html_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.97.1',
            assets: [
              {
                name: 'kinloom-v0.97.1.intoto.jsonl',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-v0.97.1.intoto.jsonl',
              },
              {
                name: 'kinloom-worker-v0.97.1.mjs',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-worker-v0.97.1.mjs',
              },
              {
                name: 'kinloom-release-manifest-v0.97.1.json',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-release-manifest-v0.97.1.json',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith('kinloom-release-manifest-v0.97.1.json')) {
        return new Response(
          JSON.stringify({
            worker_bundle: { filename: 'kinloom-worker-v0.97.1.mjs', sha256: bundleSha },
            migrations_manifest: { names: [] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith('.intoto.jsonl')) {
        return new Response(VALID_PROVENANCE_JSONL, { status: 200 });
      }
      if (url.endsWith('kinloom-worker-v0.97.1.mjs')) {
        return new Response(SAMPLE_WORKER_BUNDLE, { status: 200 });
      }
      if (method === 'GET' && url.endsWith('/deployments')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: { deployments: [{ versions: [{ version_id: 'ver_stable_prev', percentage: 100 }] }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (method === 'POST' && url.endsWith('/versions')) {
        return new Response(JSON.stringify({ success: true, result: { id: 'ver_broken_new' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (method === 'POST' && url.endsWith('/deployments')) {
        const body = JSON.parse(String(init?.body)) as { versions: Array<{ version_id: string }> };
        promotedVersionIds.push(body.versions[0]!.version_id);
        return new Response(JSON.stringify({ success: true, result: { id: 'dep_ok' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === 'https://archive.example.com/api/health') {
        return new Response(JSON.stringify({ status: 'degraded' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    };

    const selfUpdate = new CloudflareWorkersSelfUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.97.0',
      credentials: { accountId: 'acc_123', scriptName: 'kinloom-site', apiToken: 'tok_secret' },
      healthCheckOrigin: 'https://archive.example.com',
      fetchImpl: mockFetch,
    });
    const adapter = new D1SiteUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.97.0',
      fetchImpl: mockFetch,
      deployHook: selfUpdate,
    });

    const service = new SiteUpdateService(adapter, clock);
    const result = await service.applyUpdate(
      { target_version: '0.97.1', create_backup: true, confirm_major_upgrade: false },
      'admin@example.com'
    );

    expect(result.run.status).toBe('rolled_back');
    expect(promotedVersionIds).toEqual(['ver_broken_new', 'ver_stable_prev']);

    const persistedRuns = await adapter.listRuns();
    expect(persistedRuns).toHaveLength(1);
    expect(persistedRuns[0]?.status).toBe('rolled_back');
    expect(persistedRuns[0]?.steps.some((s) => s.step === 'health_check' && s.status === 'fail')).toBe(true);
    expect(persistedRuns[0]?.steps.some((s) => s.step === 'rollback' && s.status === 'pass')).toBe(true);
  });

  it('handles scheduled() cron handler: manual skip, outside-window skip, patch_only skips minor, minor_and_patch applies', async () => {
    const bundleSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);
    const [majorPart = '0', minorPart = '0'] = KINLOOM_WORKER_VERSION.split('.');
    const nextMinorVersion = `${Number(majorPart)}.${Number(minorPart) + 1}.0`;
    const minorTag = `v${nextMinorVersion}`;
    let releaseFetches = 0;
    const promotedVersions: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('api.github.com/repos/Tiberriver256/kinloom/releases/latest')) {
        releaseFetches += 1;
        return new Response(
          JSON.stringify({
            tag_name: minorTag,
            name: `Kinloom ${minorTag}`,
            published_at: '2026-11-29T03:00:00Z',
            html_url: `https://github.com/Tiberriver256/kinloom/releases/tag/${minorTag}`,
            assets: [
              {
                name: `kinloom-${minorTag}.intoto.jsonl`,
                browser_download_url: `https://github.com/Tiberriver256/kinloom/releases/download/${minorTag}/kinloom-${minorTag}.intoto.jsonl`,
              },
              {
                name: `kinloom-worker-${minorTag}.mjs`,
                browser_download_url: `https://github.com/Tiberriver256/kinloom/releases/download/${minorTag}/kinloom-worker-${minorTag}.mjs`,
              },
              {
                name: `kinloom-release-manifest-${minorTag}.json`,
                browser_download_url: `https://github.com/Tiberriver256/kinloom/releases/download/${minorTag}/kinloom-release-manifest-${minorTag}.json`,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith(`kinloom-release-manifest-${minorTag}.json`)) {
        return new Response(
          JSON.stringify({
            worker_bundle: { filename: `kinloom-worker-${minorTag}.mjs`, sha256: bundleSha },
            migrations_manifest: { names: [] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith('.intoto.jsonl')) {
        return new Response(VALID_PROVENANCE_JSONL, { status: 200 });
      }
      if (url.endsWith(`kinloom-worker-${minorTag}.mjs`)) {
        return new Response(SAMPLE_WORKER_BUNDLE, { status: 200 });
      }
      if (method === 'GET' && url.endsWith('/deployments')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: { deployments: [{ versions: [{ version_id: 'ver_cron_prev', percentage: 100 }] }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (method === 'POST' && url.endsWith('/versions')) {
        return new Response(JSON.stringify({ success: true, result: { id: 'ver_cron_098' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (method === 'POST' && url.endsWith('/deployments')) {
        const body = JSON.parse(String(init?.body)) as { versions: Array<{ version_id: string }> };
        promotedVersions.push(body.versions[0]!.version_id);
        return new Response(JSON.stringify({ success: true, result: { id: 'dep_cron_098' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === 'https://archive.example.com/api/health') {
        return new Response(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    };

    const baseEnv: KinloomWorkerEnv = {
      DB: db,
      MEDIA_BUCKET: bucket,
      SESSION_SECRET: 'test-session-secret-32-chars-minimum',
      CLOUDFLARE_ACCOUNT_ID: 'acc_cron',
      CLOUDFLARE_WORKER_SCRIPT_NAME: 'kinloom-cron',
      CLOUDFLARE_WORKERS_API_TOKEN: 'tok_cron',
      SITE_ORIGIN: 'https://archive.example.com',
    };

    const seedPolicy = async (mode: 'manual' | 'patch_only' | 'minor_and_patch', windowUtc: string) => {
      await db
        .prepare(
          `INSERT INTO site_update_policy (id, mode, channel, auto_backup_before_update, auto_rollback_on_health_failure, maintenance_window_utc)
           VALUES (1, ?, 'stable', 1, 1, ?)
           ON CONFLICT(id) DO UPDATE SET mode = excluded.mode, maintenance_window_utc = excluded.maintenance_window_utc`
        )
        .bind(mode, windowUtc)
        .run();
    };

    // 1) manual policy -> skips without fetching GitHub
    await seedPolicy('manual', '03:00-05:00');
    const manualWorker = createCloudflareWorker({
      siteConfig: SYNTHETIC_SITE_CONFIG,
      clock: new FixedClock(new Date('2026-11-29T03:30:00Z')),
      siteUpdateFetch: mockFetch,
    });
    await manualWorker.scheduled!(makeController(), baseEnv);
    expect(releaseFetches).toBe(0);
    expect(promotedVersions).toEqual([]);

    // 2) outside maintenance window (12:00 UTC vs 03:00-05:00) -> skips without fetching GitHub
    await seedPolicy('minor_and_patch', '03:00-05:00');
    const outsideWindowWorker = createCloudflareWorker({
      siteConfig: SYNTHETIC_SITE_CONFIG,
      clock: new FixedClock(new Date('2026-11-29T12:00:00Z')),
      siteUpdateFetch: mockFetch,
    });
    await outsideWindowWorker.scheduled!(makeController(), baseEnv);
    expect(releaseFetches).toBe(0);
    expect(promotedVersions).toEqual([]);

    // 3) patch_only inside window with minor release (0.98.0) -> checks feed, skips minor
    await seedPolicy('patch_only', '03:00-05:00');
    const patchOnlyWorker = createCloudflareWorker({
      siteConfig: SYNTHETIC_SITE_CONFIG,
      clock: new FixedClock(new Date('2026-11-29T03:30:00Z')),
      siteUpdateFetch: mockFetch,
    });
    await patchOnlyWorker.scheduled!(makeController(), baseEnv);
    expect(releaseFetches).toBe(1);
    expect(promotedVersions).toEqual([]);

    // 4) minor_and_patch inside window -> applies minor release automatically
    await seedPolicy('minor_and_patch', '03:00-05:00');
    const minorAndPatchWorker = createCloudflareWorker({
      siteConfig: SYNTHETIC_SITE_CONFIG,
      clock: new FixedClock(new Date('2026-11-29T03:30:00Z')),
      siteUpdateFetch: mockFetch,
    });
    await minorAndPatchWorker.scheduled!(makeController(), baseEnv);
    expect(promotedVersions).toEqual(['ver_cron_098']);

    const runRow = await db
      .prepare(
        'SELECT status, trigger_source, to_version FROM site_update_runs ORDER BY started_at DESC LIMIT 1'
      )
      .first<{ status: string; trigger_source: string; to_version: string }>();
    expect(runRow).toEqual({
      status: 'succeeded',
      trigger_source: 'auto_policy',
      to_version: nextMinorVersion,
    });

    // 5) unconfigured Worker (no credentials, no deployHook) -> skips cleanly
    const unconfiguredEnv: KinloomWorkerEnv = {
      DB: db,
      MEDIA_BUCKET: bucket,
      SESSION_SECRET: 'test-session-secret-32-chars-minimum',
    };
    const fetchesBefore = releaseFetches;
    await minorAndPatchWorker.scheduled!(makeController(), unconfiguredEnv);
    expect(releaseFetches).toBe(fetchesBefore);
  });

  it('always gives siteUpdateDeployHook precedence over built-in CloudflareWorkersSelfUpdateAdapter', async () => {
    const customApply = vi.fn(async () => ({ ok: true, detail: 'Custom deploy hook executed.' }));
    const customHealth = vi.fn(async () => ({ ok: true, detail: 'Custom health OK.' }));
    const customRollback = vi.fn(async () => ({ ok: true, detail: 'Custom rollback OK.' }));

    const nextPatchVersion = `${KINLOOM_WORKER_VERSION.split('.').slice(0, 2).join('.')}.${Number(KINLOOM_WORKER_VERSION.split('.')[2]) + 1}`;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('api.github.com')) {
        return new Response(
          JSON.stringify({
            tag_name: `v${nextPatchVersion}`,
            name: `Kinloom v${nextPatchVersion}`,
            published_at: '2026-11-29T03:00:00Z',
            html_url: `https://github.com/Tiberriver256/kinloom/releases/tag/v${nextPatchVersion}`,
            assets: [],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error(`Built-in Cloudflare API should not have been called: ${url}`);
    };

    const worker = createCloudflareWorker({
      siteConfig: SYNTHETIC_SITE_CONFIG,
      clock: new FixedClock(new Date('2026-11-29T03:30:00Z')),
      siteUpdateFetch: mockFetch,
      siteUpdateDeployHook: {
        applyRelease: customApply,
        verifyPostUpdateHealth: customHealth,
        rollbackToCheckpoint: customRollback,
      },
    });

    await worker.scheduled!(makeController(), {
      DB: db,
      MEDIA_BUCKET: bucket,
      SESSION_SECRET: 'test-session-secret-32-chars-minimum',
      CLOUDFLARE_ACCOUNT_ID: 'acc_should_be_ignored',
      CLOUDFLARE_WORKER_SCRIPT_NAME: 'script_should_be_ignored',
      CLOUDFLARE_WORKERS_API_TOKEN: 'tok_should_be_ignored',
      SITE_ORIGIN: 'https://archive.example.com',
    });

    expect(customApply).toHaveBeenCalledTimes(1);
    expect(customHealth).toHaveBeenCalledTimes(1);
  });

  it('covers SPA upload error branches, webhook deploy hook edge cases, selfHostedEntry env/D1 fallbacks, and runtimeConfigStore edge cases', async () => {
    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));
    const bundleSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);
    const validIndex = await buildSampleSpaAssetEntry(
      '/index.html',
      '<html></html>',
      'text/html; charset=utf-8'
    );
    const validSpaJson = JSON.stringify({
      version: '0.99.1',
      tag: 'v0.99.1',
      files: [validIndex],
    });
    const validSpaSha = await computeSha256Hex(validSpaJson);

    const makeAdapter = (fetchImpl: typeof fetch) =>
      new CloudflareWorkersSelfUpdateAdapter({
        db,
        bucket,
        clock,
        currentVersion: '0.99.0',
        credentials: { accountId: 'acc_1', scriptName: 'script_1', apiToken: 'tok_1' },
        healthCheckOrigin: 'https://archive.example.com',
        fetchImpl,
      });

    const spaBaseRelease: SiteUpdateReleaseInfo = {
      version: '0.99.1',
      tag: 'v0.99.1',
      published_at: '2026-11-29T03:00:00Z',
      bump_kind: 'patch',
      summary: 'Patch',
      highlights: [],
      sha256: bundleSha,
      provenance_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.1/kinloom-v0.99.1.intoto.jsonl',
      release_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.99.1',
      bundle_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.1/kinloom-worker-v0.99.1.mjs',
      spa_assets_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.1/kinloom-spa-assets-v0.99.1.json',
      spa_assets_sha256: validSpaSha,
      requires_migrations: [],
      breaking_notes: null,
    };

    // 1) Missing spa_assets_sha256 when spa_assets_url is set
    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL);
          return new Response(SAMPLE_WORKER_BUNDLE);
        }).applyRelease({
          release: { ...spaBaseRelease, spa_assets_sha256: null },
          checkpoint: null,
        })
      ).detail
    ).toContain('missing a required SPA assets SHA-256');

    // 2) SPA download HTTP 500
    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          return new Response('err', { status: 500 });
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).detail
    ).toContain('Failed to download SPA assets bundle');

    // 3) Tampered SPA SHA-256
    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          return new Response('{"tampered":true}');
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).detail
    ).toContain('SPA assets SHA-256 checksum mismatch');

    // 4) Malformed SPA JSON (matching sha256)
    const badJsonBytes = '{malformed';
    const badJsonSha = await computeSha256Hex(badJsonBytes);
    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          return new Response(badJsonBytes);
        }).applyRelease({
          release: { ...spaBaseRelease, spa_assets_sha256: badJsonSha },
          checkpoint: null,
        })
      ).detail
    ).toContain('malformed JSON');

    // 5) Empty SPA files array
    const emptyFilesText = JSON.stringify({ files: [] });
    const emptyFilesSha = await computeSha256Hex(emptyFilesText);
    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          return new Response(emptyFilesText);
        }).applyRelease({
          release: { ...spaBaseRelease, spa_assets_sha256: emptyFilesSha },
          checkpoint: null,
        })
      ).detail
    ).toContain('zero files');

    // 6) Invalid SPA file entry & mismatched 32-hex Cloudflare asset hash
    const invalidEntryText = JSON.stringify({ files: [{ path: 'no-leading-slash', hash: 'abc', size: 1 }] });
    const invalidEntrySha = await computeSha256Hex(invalidEntryText);
    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          return new Response(invalidEntryText);
        }).applyRelease({
          release: { ...spaBaseRelease, spa_assets_sha256: invalidEntrySha },
          checkpoint: null,
        })
      ).detail
    ).toContain('invalid file entry');

    const mismatchedHashText = JSON.stringify({
      files: [{ ...validIndex, hash: '0'.repeat(32) }],
    });
    const mismatchedHashSha = await computeSha256Hex(mismatchedHashText);
    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          return new Response(mismatchedHashText);
        }).applyRelease({
          release: { ...spaBaseRelease, spa_assets_sha256: mismatchedHashSha },
          checkpoint: null,
        })
      ).detail
    ).toContain('32-hex asset hash mismatch');

    // 7) Failed /assets-upload-session, unknown bucket hash, failed bucket upload, and missing completion JWT
    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          if (u.endsWith('.json')) return new Response(validSpaJson);
          return new Response('bad gateway', { status: 502 });
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).detail
    ).toContain('assets upload session failed');

    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          if (u.endsWith('.json')) return new Response(validSpaJson);
          return new Response(
            JSON.stringify({ success: true, result: { jwt: 'jwt_1', buckets: [['f'.repeat(32)]] } })
          );
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).detail
    ).toContain('unknown file hash');

    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          if (u.endsWith('.json')) return new Response(validSpaJson);
          if (u.endsWith('/assets-upload-session')) {
            return new Response(
              JSON.stringify({ success: true, result: { jwt: 'jwt_1', buckets: [[validIndex.hash]] } })
            );
          }
          return new Response('upload error', { status: 500 });
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).detail
    ).toContain('assets bucket upload failed');

    expect(
      (
        await makeAdapter(async (input) => {
          const u = String(input);
          if (u.endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL);
          if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
          if (u.endsWith('.json')) return new Response(validSpaJson);
          if (u.endsWith('/assets-upload-session')) {
            return new Response(
              JSON.stringify({ success: true, result: { jwt: 'jwt_1', buckets: [[validIndex.hash]] } })
            );
          }
          return new Response(JSON.stringify({ success: true, result: {} }));
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).detail
    ).toContain('without returning a completion JWT');

    // 8) Webhook deploy hook edge cases (malformed URL, HTTP URL, 500 status, network throw, fallback vs no-fallback rollback)
    expect(
      (
        await createWebhookSiteUpdateDeployHook({
          deployHookUrl: ':::bad',
          healthCheckOrigin: 'https://archive.example.com',
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).ok
    ).toBe(false);
    expect(
      (
        await createWebhookSiteUpdateDeployHook({
          deployHookUrl: 'http://insecure.example.com/hook',
          healthCheckOrigin: 'https://archive.example.com',
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).ok
    ).toBe(false);
    expect(
      (
        await createWebhookSiteUpdateDeployHook({
          deployHookUrl: 'https://hooks.example.com/fail',
          healthCheckOrigin: 'https://archive.example.com',
          fetchImpl: async () => new Response('err', { status: 500 }),
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).ok
    ).toBe(false);
    expect(
      (
        await createWebhookSiteUpdateDeployHook({
          deployHookUrl: 'https://hooks.example.com/throw',
          healthCheckOrigin: 'https://archive.example.com',
          fetchImpl: async () => {
            throw new Error('hook unreachable');
          },
        }).applyRelease({ release: spaBaseRelease, checkpoint: null })
      ).ok
    ).toBe(false);

    const noFallbackHook = createWebhookSiteUpdateDeployHook({
      deployHookUrl: 'https://hooks.example.com/ok',
      healthCheckOrigin: 'https://archive.example.com',
      fetchImpl: async () => new Response('ok', { status: 200 }),
    });
    expect((await noFallbackHook.verifyPostUpdateHealth('0.99.1')).ok).toBe(true);
    expect(
      (
        await noFallbackHook.rollbackToCheckpoint({
          checkpoint: {
            checkpoint_id: 'chk_1',
            created_at: '2026-11-29T03:00:00Z',
            created_by: 'admin@example.com',
            from_version: '0.99.0',
            target_version: '0.99.1',
            head_revision_id: 1,
            entity_count: 1,
            schema_migration_level: '0010_site_update_runtime.sql',
            backup_ref: 'r2://backups/updates/chk_1.json',
            d1_bookmark: 'd1-rev-1',
            note: null,
          },
          restoreDataSnapshot: false,
        })
      ).ok
    ).toBe(false);

    const withFallbackHook = createWebhookSiteUpdateDeployHook({
      deployHookUrl: 'https://hooks.example.com/ok',
      healthCheckOrigin: 'https://archive.example.com',
      fallbackRollbackHook: {
        async getCurrentWorkerVersionId() {
          return 'ver_fb_1';
        },
        async runMigrations() {
          return { ok: true, detail: 'fb mig ok' };
        },
        async rollbackToCheckpoint() {
          return { ok: true, detail: 'fb rollback ok' };
        },
      },
    });
    expect(await withFallbackHook.getCurrentWorkerVersionId!()).toBe('ver_fb_1');
    expect((await withFallbackHook.runMigrations!({ migrations: [], release: null })).ok).toBe(true);
    expect(
      (
        await withFallbackHook.rollbackToCheckpoint({
          checkpoint: {
            checkpoint_id: 'chk_1',
            created_at: '2026-11-29T03:00:00Z',
            created_by: 'admin@example.com',
            from_version: '0.99.0',
            target_version: '0.99.1',
            head_revision_id: 1,
            entity_count: 1,
            schema_migration_level: '0010_site_update_runtime.sql',
            backup_ref: 'r2://backups/updates/chk_1.json',
            d1_bookmark: 'd1-rev-1',
            note: null,
          },
          restoreDataSnapshot: false,
        })
      ).detail
    ).toBe('fb rollback ok');

    // 9) selfHostedEntry & runtimeConfigStore edge cases
    expect(
      buildFallbackSiteConfigFromEnv({ SITE_ORIGIN: 'https://alder-archive.workers.dev' }).site.title
    ).toBe('Alder Family Archive');
    expect(buildFallbackSiteConfigFromEnv({ SITE_ORIGIN: ':::invalid' }).site.title).toBe('Family Archive');

    const shDb = (await mf.getD1Database('SELF_HOSTED_DB')) as unknown as D1Database;
    expect(await loadSiteRuntimeConfig(shDb)).toBeNull();
    expect(await ensureSiteUpdateCheckpointsWorkerVersionColumn(shDb)).toBe(false);
    expect(
      await persistSiteRuntimeConfig(shDb, {
        siteConfig: SYNTHETIC_SITE_CONFIG,
        updatedAt: clock.nowIso(),
      })
    ).toBe(false);

    const selfHosted = createSelfHostedCloudflareWorker({ clock });
    const shEnv: KinloomWorkerEnv = {
      DB: shDb,
      MEDIA_BUCKET: bucket,
      SESSION_SECRET: 'kinloom-self-hosted-session-secret-32chars',
      ARCHIVE_MODE: 'public',
      SITE_ORIGIN: 'https://mercer-archive.workers.dev',
      CF_WEB_ANALYTICS_TOKEN: '0123456789abcdef0123456789abcdef',
    };
    // Fallback boot (autoBootstraps D1 + derives Mercer Family Archive from SITE_ORIGIN + HEAD /api/health)
    const headHealth = await selfHosted.fetch(
      new Request('https://mercer-archive.workers.dev/api/health', { method: 'HEAD' }),
      shEnv
    );
    expect(headHealth.status).toBe(200);

    const fallbackCfgRes = await selfHosted.fetch(
      new Request('https://mercer-archive.workers.dev/api/site-config'),
      shEnv
    );
    const fallbackCfg = (await fallbackCfgRes.json()) as { siteConfig: KinloomSiteConfig };
    expect(fallbackCfg.siteConfig.site.title).toBe('Mercer Family Archive');

    // Override via KINLOOM_SITE_CONFIG_JSON with siteConfig.plugins aliases + scheduled()
    const envJsonConfig = JSON.stringify({
      schemaVersion: 1,
      site: {
        title: 'Env Configured Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
      },
      plugins: ['recipes', 'open-finance', 'book-publishing', 'page-visit-stats', 'pronunciation'],
    });
    const envCfgRes = await selfHosted.fetch(
      new Request('https://mercer-archive.workers.dev/api/site-config'),
      { ...shEnv, KINLOOM_SITE_CONFIG_JSON: envJsonConfig }
    );
    const envCfg = (await envCfgRes.json()) as {
      siteConfig: KinloomSiteConfig;
      enabledServerPlugins: string[];
    };
    expect(envCfg.siteConfig.site.title).toBe('Env Configured Archive');
    expect(envCfg.enabledServerPlugins).toContain(RECIPES_PLUGIN_ID);

    // Malformed KINLOOM_SITE_CONFIG_JSON falls back cleanly to D1 site_runtime_config
    const malformedEnvRes = await selfHosted.fetch(
      new Request('https://mercer-archive.workers.dev/api/site-config'),
      { ...shEnv, KINLOOM_SITE_CONFIG_JSON: '{not-valid-json' }
    );
    expect(malformedEnvRes.status).toBe(200);

    await selfHosted.scheduled!(makeController(), shEnv);

    // Corrupted worker_options_json in site_runtime_config degrades to {}
    await shDb
      .prepare('UPDATE site_runtime_config SET worker_options_json = ? WHERE id = 1')
      .bind('[]')
      .run();
    expect((await loadSiteRuntimeConfig(shDb))?.workerOptions).toEqual({});
    await shDb
      .prepare('UPDATE site_runtime_config SET worker_options_json = ? WHERE id = 1')
      .bind('{bad-json')
      .run();
    expect((await loadSiteRuntimeConfig(shDb))?.workerOptions).toEqual({});
  });

  it('covers adapter failure branches, legacy D1 schema fallback, and release artifact packaging (bundled Worker + SPA assets)', async () => {
    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));
    const bundleSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);

    const makeAdapter = (fetchImpl: typeof fetch) =>
      new CloudflareWorkersSelfUpdateAdapter({
        db,
        bucket,
        clock,
        currentVersion: '0.97.0',
        credentials: { accountId: 'acc_1', scriptName: 'script_1', apiToken: 'tok_1' },
        healthCheckOrigin: 'https://archive.example.com',
        fetchImpl,
      });

    // getCurrentWorkerVersionId handles non-OK, empty deployments, and thrown errors
    expect(
      await makeAdapter(async () => new Response('err', { status: 500 })).getCurrentWorkerVersionId()
    ).toBeNull();
    expect(
      await makeAdapter(
        async () => new Response(JSON.stringify({ success: true, result: { deployments: [] } }))
      ).getCurrentWorkerVersionId()
    ).toBeNull();
    expect(
      await makeAdapter(async () => {
        throw new Error('network down');
      }).getCurrentWorkerVersionId()
    ).toBeNull();

    // runMigrations edge cases
    const emptyMig = await makeAdapter(async () => new Response('')).runMigrations({
      migrations: [],
      release: null,
    });
    expect(emptyMig.ok).toBe(true);

    const noRelMig = await makeAdapter(async () => new Response('')).runMigrations({
      migrations: ['0010.sql'],
      release: null,
    });
    expect(noRelMig.ok).toBe(false);

    const baseRelease: SiteUpdateReleaseInfo = {
      version: '0.97.1',
      tag: 'v0.97.1',
      published_at: '2026-11-29T03:00:00Z',
      bump_kind: 'patch',
      summary: 'Patch',
      highlights: [],
      sha256: bundleSha,
      provenance_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-v0.97.1.intoto.jsonl',
      release_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.97.1',
      bundle_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-worker-v0.97.1.mjs',
      migrations_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-migrations-v0.97.1.json',
      requires_migrations: [],
      breaking_notes: null,
    };

    expect(
      (
        await makeAdapter(async () => new Response('')).runMigrations({
          migrations: ['0010.sql'],
          release: { ...baseRelease, migrations_url: 'http://evil.example.com/m.json' },
        })
      ).ok
    ).toBe(false);

    expect(
      (
        await makeAdapter(async () => new Response('err', { status: 404 })).runMigrations({
          migrations: ['0010.sql'],
          release: baseRelease,
        })
      ).ok
    ).toBe(false);

    expect(
      (
        await makeAdapter(
          async () => new Response(JSON.stringify({ version: '0.97.1', tag: 'v0.97.1', migrations: [] }))
        ).runMigrations({ migrations: ['0010_missing.sql'], release: baseRelease })
      ).ok
    ).toBe(false);

    expect(
      (
        await makeAdapter(
          async () =>
            new Response(
              JSON.stringify({
                version: '0.97.1',
                tag: 'v0.97.1',
                migrations: [{ name: '0010.sql', sha256: '0'.repeat(64), sql: ADDITIVE_MIGRATION_SQL }],
              })
            )
        ).runMigrations({ migrations: ['0010.sql'], release: baseRelease })
      ).ok
    ).toBe(false);

    // SQL execution failure on non-existent table
    const brokenAlterSql = 'ALTER TABLE nonexistent_table ADD COLUMN foo TEXT;';
    const brokenAlterSha = await computeSha256Hex(brokenAlterSql);
    expect(
      (
        await makeAdapter(
          async () =>
            new Response(
              JSON.stringify({
                version: '0.97.1',
                tag: 'v0.97.1',
                migrations: [{ name: '0010_broken.sql', sha256: brokenAlterSha, sql: brokenAlterSql }],
              })
            )
        ).runMigrations({ migrations: ['0010_broken.sql'], release: baseRelease })
      ).ok
    ).toBe(false);

    // Re-running additive migration with ALTER TABLE ADD COLUMN tolerates duplicate column name
    const migSha = await computeSha256Hex(ADDITIVE_MIGRATION_SQL);
    const idempotentAdapter = makeAdapter(
      async () =>
        new Response(
          JSON.stringify({
            version: '0.97.1',
            tag: 'v0.97.1',
            migrations: [{ name: '0010.sql', sha256: migSha, sql: ADDITIVE_MIGRATION_SQL }],
          })
        )
    );
    expect(
      (await idempotentAdapter.runMigrations({ migrations: ['0010.sql'], release: baseRelease })).ok
    ).toBe(true);
    expect(
      (await idempotentAdapter.runMigrations({ migrations: ['0010.sql'], release: baseRelease })).ok
    ).toBe(true);

    // Health probe: plain text 200 OK, unhealthy JSON (ok: false & status: 'degraded'), and thrown fetch error
    expect(
      (await makeAdapter(async () => new Response('ok', { status: 200 })).verifyPostUpdateHealth('0.97.1')).ok
    ).toBe(true);
    expect(
      (
        await makeAdapter(
          async () =>
            new Response(JSON.stringify({ ok: false }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
        ).verifyPostUpdateHealth('0.97.1')
      ).ok
    ).toBe(false);
    expect(
      (
        await makeAdapter(
          async () =>
            new Response(JSON.stringify({ status: 'degraded' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
        ).verifyPostUpdateHealth('0.97.1')
      ).ok
    ).toBe(false);
    expect(
      (
        await makeAdapter(async () => {
          throw new Error('ECONNRESET');
        }).verifyPostUpdateHealth('0.97.1')
      ).ok
    ).toBe(false);

    // Provenance verification failure paths + bundle download HTTP 500
    expect(
      (
        await makeAdapter(async () => new Response('missing', { status: 404 })).applyRelease({
          release: baseRelease,
          checkpoint: null,
        })
      ).ok
    ).toBe(false);
    expect(
      (
        await makeAdapter(async () => new Response('   ', { status: 200 })).applyRelease({
          release: baseRelease,
          checkpoint: null,
        })
      ).ok
    ).toBe(false);
    expect(
      (
        await makeAdapter(async () => new Response('{bad-json', { status: 200 })).applyRelease({
          release: baseRelease,
          checkpoint: null,
        })
      ).ok
    ).toBe(false);
    expect(
      (
        await makeAdapter(async () => new Response('[]', { status: 200 })).applyRelease({
          release: baseRelease,
          checkpoint: null,
        })
      ).ok
    ).toBe(false);

    // DSSE provenance payload verification: matching digest succeeds, mismatched or corrupt base64 rejected
    const matchingDsseStatement = JSON.stringify({
      _type: 'https://in-toto.io/Statement/v1',
      predicateType: 'https://slsa.dev/provenance/v1',
      subject: [{ name: 'kinloom-worker-v0.97.1.mjs', digest: { sha256: bundleSha } }],
    });
    const mismatchedDsseStatement = JSON.stringify({
      _type: 'https://in-toto.io/Statement/v1',
      predicateType: 'https://slsa.dev/provenance/v1',
      subject: [{ name: 'kinloom-worker-v0.97.1.mjs', digest: { sha256: 'f'.repeat(64) } }],
    });
    const mismatchDsseBundle = JSON.stringify({
      dsseEnvelope: {
        payloadType: 'application/vnd.in-toto+json',
        payload: Buffer.from(mismatchedDsseStatement, 'utf8').toString('base64'),
      },
    });
    const mismatchRes = await makeAdapter(async (input) => {
      if (String(input).endsWith('.intoto.jsonl')) return new Response(mismatchDsseBundle);
      return new Response(SAMPLE_WORKER_BUNDLE);
    }).applyRelease({ release: baseRelease, checkpoint: null });
    expect(mismatchRes.ok).toBe(false);
    expect(mismatchRes.detail).toContain('subject digest does not match');

    const corruptDsseRes = await makeAdapter(async (input) => {
      if (String(input).endsWith('.intoto.jsonl')) {
        return new Response(JSON.stringify({ payload: '!!!not-valid-base64!!!' }));
      }
      return new Response(SAMPLE_WORKER_BUNDLE);
    }).applyRelease({ release: baseRelease, checkpoint: null });
    expect(corruptDsseRes.ok).toBe(false);
    expect(corruptDsseRes.detail).toContain('DSSE payload could not be decoded');

    const matchingDsseBundle = JSON.stringify({
      dsseEnvelope: {
        payloadType: 'application/vnd.in-toto+json',
        payload: Buffer.from(matchingDsseStatement, 'utf8').toString('base64'),
      },
    });
    const matchingDsseRes = await makeAdapter(async (input) => {
      const u = String(input);
      if (u.endsWith('.intoto.jsonl')) return new Response(matchingDsseBundle);
      if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
      if (u.endsWith('/versions')) {
        return new Response(JSON.stringify({ success: true, result: { id: 'ver_dsse_ok' } }));
      }
      if (u.endsWith('/deployments')) {
        return new Response(JSON.stringify({ success: true, result: { id: 'dep_dsse_ok' } }));
      }
      return new Response('not found', { status: 404 });
    }).applyRelease({ release: baseRelease, checkpoint: null });
    expect(matchingDsseRes.ok).toBe(true);

    // Multi-line .intoto.jsonl bundle: succeeds when a later line matches bundleSha, rejects when no line matches
    const multiLineMatchingBundle = `${mismatchDsseBundle}\n\n${matchingDsseBundle}\n`;
    const multiLineMatchRes = await makeAdapter(async (input) => {
      const u = String(input);
      if (u.endsWith('.intoto.jsonl')) return new Response(multiLineMatchingBundle);
      if (u.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE);
      if (u.endsWith('/versions')) {
        return new Response(JSON.stringify({ success: true, result: { id: 'ver_multiline_ok' } }));
      }
      if (u.endsWith('/deployments')) {
        return new Response(JSON.stringify({ success: true, result: { id: 'dep_multiline_ok' } }));
      }
      return new Response('not found', { status: 404 });
    }).applyRelease({ release: baseRelease, checkpoint: null });
    expect(multiLineMatchRes.ok).toBe(true);

    const multiLineMismatchBundle = `${mismatchDsseBundle}\n${mismatchDsseBundle}\n`;
    const multiLineMismatchRes = await makeAdapter(async (input) => {
      if (String(input).endsWith('.intoto.jsonl')) return new Response(multiLineMismatchBundle);
      return new Response(SAMPLE_WORKER_BUNDLE);
    }).applyRelease({ release: baseRelease, checkpoint: null });
    expect(multiLineMismatchRes.ok).toBe(false);
    expect(multiLineMismatchRes.detail).toContain('subject digest does not match');

    // runMigrations records applied migrations into Wrangler d1_migrations ledger when present (idempotently)
    await db
      .prepare(
        'CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT NOT NULL)'
      )
      .run();
    const ledgerMigAdapter = makeAdapter(
      async () =>
        new Response(
          JSON.stringify({
            version: '0.97.1',
            tag: 'v0.97.1',
            migrations: [{ name: '0011_ledger_smoke.sql', sha256: migSha, sql: ADDITIVE_MIGRATION_SQL }],
          })
        )
    );
    expect(
      (await ledgerMigAdapter.runMigrations({ migrations: ['0011_ledger_smoke.sql'], release: baseRelease }))
        .ok
    ).toBe(true);
    // Re-running ignores duplicates cleanly
    expect(
      (await ledgerMigAdapter.runMigrations({ migrations: ['0011_ledger_smoke.sql'], release: baseRelease }))
        .ok
    ).toBe(true);
    const ledgerRows = await db
      .prepare("SELECT name FROM d1_migrations WHERE name = '0011_ledger_smoke.sql'")
      .all<{ name: string }>();
    expect(ledgerRows.results).toHaveLength(1);
    await db.prepare('DROP TABLE IF EXISTS d1_migrations').run();
    expect(
      (
        await makeAdapter(async (input) => {
          if (String(input).endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL);
          return new Response('bundle unavailable', { status: 500 });
        }).applyRelease({ release: baseRelease, checkpoint: null })
      ).ok
    ).toBe(false);

    // Upload failure (JSON & non-JSON) & deployment promotion failure
    const uploadFailAdapter = makeAdapter(async (input) => {
      const url = String(input);
      if (url.endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL, { status: 200 });
      if (url.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE, { status: 200 });
      return new Response(
        JSON.stringify({ success: false, errors: [{ message: 'Script limit exceeded' }] }),
        {
          status: 400,
        }
      );
    });
    const uploadFail = await uploadFailAdapter.applyRelease({ release: baseRelease, checkpoint: null });
    expect(uploadFail.ok).toBe(false);
    expect(uploadFail.detail).toContain('Script limit exceeded');

    const uploadNonJsonAdapter = makeAdapter(async (input) => {
      const url = String(input);
      if (url.endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL, { status: 200 });
      if (url.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE, { status: 200 });
      return new Response('<html>502</html>', { status: 502 });
    });
    expect((await uploadNonJsonAdapter.applyRelease({ release: baseRelease, checkpoint: null })).ok).toBe(
      false
    );

    const promoteFailAdapter = makeAdapter(async (input, init) => {
      const url = String(input);
      if (url.endsWith('.intoto.jsonl')) return new Response(VALID_PROVENANCE_JSONL, { status: 200 });
      if (url.endsWith('.mjs')) return new Response(SAMPLE_WORKER_BUNDLE, { status: 200 });
      if (url.endsWith('/versions')) {
        return new Response(JSON.stringify({ success: true, result: { id: 'ver_x' } }), { status: 200 });
      }
      return new Response('bad gateway', { status: 502, statusText: String(init?.method) });
    });
    const promoteFail = await promoteFailAdapter.applyRelease({ release: baseRelease, checkpoint: null });
    expect(promoteFail.ok).toBe(false);
    expect(promoteFail.detail).toContain('HTTP 502');

    // Rollback resolving worker_version_id from R2 JSON fallback, empty backup_ref, corrupted R2 JSON, missing R2 object, and promotion failure
    await bucket.put(
      'backups/updates/chk_r2_fallback.json',
      JSON.stringify({ worker_version_id: 'ver_from_r2' })
    );
    await bucket.put('backups/updates/chk_r2_corrupt.json', '{not-json');

    const r2RollbackAdapter = makeAdapter(
      async () => new Response(JSON.stringify({ success: true, result: { id: 'dep_r2' } }), { status: 200 })
    );
    const makeCp = (id: string, backupRef: string, workerVersionId: string | null = null) => ({
      checkpoint_id: id,
      created_at: '2026-11-29T03:00:00Z',
      created_by: 'admin@example.com',
      from_version: '0.97.0',
      target_version: '0.97.1',
      head_revision_id: 1,
      entity_count: 1,
      schema_migration_level: '0009_site_updates.sql',
      backup_ref: backupRef,
      d1_bookmark: 'd1-rev-1',
      worker_version_id: workerVersionId,
      note: null,
    });

    const r2Rb = await r2RollbackAdapter.rollbackToCheckpoint({
      checkpoint: makeCp('chk_r2_fallback', 'r2://backups/updates/chk_r2_fallback.json'),
      restoreDataSnapshot: false,
    });
    expect(r2Rb.ok).toBe(true);
    expect(r2Rb.detail).toContain('ver_from_r2');

    expect(
      (
        await r2RollbackAdapter.rollbackToCheckpoint({
          checkpoint: makeCp('chk_empty_ref', 'r2://'),
          restoreDataSnapshot: false,
        })
      ).ok
    ).toBe(false);

    expect(
      (
        await r2RollbackAdapter.rollbackToCheckpoint({
          checkpoint: makeCp('chk_corrupt', 'r2://backups/updates/chk_r2_corrupt.json'),
          restoreDataSnapshot: false,
        })
      ).ok
    ).toBe(false);

    expect(
      (
        await r2RollbackAdapter.rollbackToCheckpoint({
          checkpoint: makeCp('chk_no_ver', 'r2://backups/updates/nonexistent.json'),
          restoreDataSnapshot: false,
        })
      ).ok
    ).toBe(false);

    expect(
      (
        await makeAdapter(async () => new Response('err', { status: 500 })).rollbackToCheckpoint({
          checkpoint: makeCp('chk_fail_promote', 'r2://backups/updates/x.json', 'ver_123'),
          restoreDataSnapshot: false,
        })
      ).ok
    ).toBe(false);

    // D1SiteUpdateAdapter legacy schema fallback + manifest error branches + runMigrations without custom hook
    const legacyDb = (await mf.getD1Database('LEGACY_DB')) as unknown as D1Database;
    await applySqlScript(legacyDb, MIGRATION_0001);
    await legacyDb
      .prepare(
        `CREATE TABLE IF NOT EXISTS site_update_checkpoints (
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

    const makeManifestReleaseFetch =
      (manifestUrl: string, manifestResp: () => Response): typeof fetch =>
      async (input) => {
        const url = String(input);
        if (url.includes('api.github.com')) {
          return new Response(
            JSON.stringify({
              tag_name: 'v0.97.1',
              published_at: '2026-11-29T03:00:00Z',
              assets: [
                {
                  name: 'kinloom-release-manifest-v0.97.1.json',
                  browser_download_url: manifestUrl,
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return manifestResp();
      };

    // Untrusted manifest URL, 404 manifest, and malformed JSON manifest all degrade safely to sha256: null
    const untrustedManifestAdapter = new D1SiteUpdateAdapter({
      db: legacyDb,
      bucket,
      clock,
      currentVersion: '0.97.0',
      fetchImpl: makeManifestReleaseFetch('http://evil.example.com/manifest.json', () => new Response('{}')),
    });
    expect((await untrustedManifestAdapter.fetchLatestRelease('stable'))?.sha256).toBeNull();

    const corruptManifestAdapter = new D1SiteUpdateAdapter({
      db: legacyDb,
      bucket,
      clock,
      currentVersion: '0.97.0',
      fetchImpl: makeManifestReleaseFetch(
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-release-manifest-v0.97.1.json',
        () => new Response('{not-json', { status: 200 })
      ),
    });
    expect((await corruptManifestAdapter.fetchLatestRelease('stable'))?.sha256).toBeNull();

    const legacyAdapter = new D1SiteUpdateAdapter({
      db: legacyDb,
      bucket,
      clock,
      currentVersion: '0.97.0',
      fetchImpl: makeManifestReleaseFetch(
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.97.1/kinloom-release-manifest-v0.97.1.json',
        () => new Response('missing manifest', { status: 404 })
      ),
    });
    const relNoManifest = await legacyAdapter.fetchLatestRelease('stable');
    expect(relNoManifest?.sha256).toBeNull();
    expect((await legacyAdapter.runMigrations(['0010.sql'])).ok).toBe(true);

    const legacyCp = await legacyAdapter.createCheckpoint({
      fromVersion: '0.97.0',
      targetVersion: '0.97.1',
      createdBy: 'admin@example.com',
    });
    expect(legacyCp.checkpoint_id).toMatch(/^chk_/);
    const listedLegacy = await legacyAdapter.listCheckpoints();
    expect(listedLegacy).toHaveLength(1);
    expect(listedLegacy[0]?.worker_version_id).toBeNull();

    // End-to-end release packaging test: bundled Worker (0 bare/relative imports, booted inside real Miniflare workerd!) + pre-built live-server SPA assets!
    const tmpOut = mkdtempSync(join(tmpdir(), 'kinloom-rel-pkg-'));
    let bundledMf: Miniflare | null = null;
    try {
      const stdout = execFileSync(
        process.execPath,
        [
          resolve(THIS_DIR, '../../../../scripts/package-worker-release.mjs'),
          '--version',
          '0.99.1',
          '--out-dir',
          tmpOut,
        ],
        { encoding: 'utf8' }
      );
      const packaged = JSON.parse(stdout) as {
        tag: string;
        worker_bundle: string;
        worker_bundle_sha256: string;
        dynamic_og_worker_bundle: string;
        dynamic_og_worker_bundle_sha256: string;
        dynamic_og_wasm: string;
        dynamic_og_wasm_sha256: string;
        spa_assets_bundle: string;
        spa_assets_sha256: string;
        spa_asset_count: number;
        release_manifest: string;
        checksums: string;
      };
      expect(packaged.tag).toBe('v0.99.1');
      expect(packaged.worker_bundle_sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(packaged.dynamic_og_worker_bundle_sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(packaged.dynamic_og_wasm_sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(packaged.spa_assets_sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(packaged.spa_asset_count).toBeGreaterThanOrEqual(2);

      // Verify zero bare @kinloom/* or relative ./ imports (and zero resvg WASM/fonts) in standard Worker bundle
      const workerBundleCode = readFileSync(packaged.worker_bundle, 'utf8');
      expect(workerBundleCode).not.toMatch(/(?:from\s+|import\s*\(\s*)['"]@kinloom\//);
      expect(workerBundleCode).not.toMatch(/(?:from\s+|import\s*\(\s*)['"]\.\.?\//);
      expect(workerBundleCode).not.toContain('./resvg.wasm');
      expect(workerBundleCode).not.toContain('resvg-wasm');
      expect(workerBundleCode).not.toContain('index_bg.wasm');
      expect(workerBundleCode).not.toContain('getBundledOgFontBuffers');
      expect(workerBundleCode).not.toContain('NEWSREADER_500_BASE64');

      // Verify dynamic-OG bundle only imports ./resvg.wasm and stays under the 3 MiB gzipped Free Tier upload limit
      const dynamicOgBundleCode = readFileSync(packaged.dynamic_og_worker_bundle, 'utf8');
      expect(dynamicOgBundleCode).toMatch(/['"]\.\/resvg\.wasm['"]/);
      const dynamicOgWasmBytes = readFileSync(packaged.dynamic_og_wasm);
      const standardGzipBytes = gzipSync(Buffer.from(workerBundleCode, 'utf8')).byteLength;
      const dynamicOgGzipBytes =
        gzipSync(Buffer.from(dynamicOgBundleCode, 'utf8')).byteLength +
        gzipSync(dynamicOgWasmBytes).byteLength;
      expect(standardGzipBytes).toBeLessThan(1024 * 1024);
      expect(dynamicOgGzipBytes).toBeGreaterThan(standardGzipBytes + 500 * 1024);
      expect(dynamicOgGzipBytes).toBeLessThan(3 * 1024 * 1024);

      // Verify SPA assets bundle has /index.html + /assets/*.js with exact 32-hex Cloudflare hashes and zero hardcoded Lincoln demo data
      const spaBundle = JSON.parse(readFileSync(packaged.spa_assets_bundle, 'utf8')) as {
        files: ReleaseSpaAssetEntry[];
      };
      const spaIndex = spaBundle.files.find((f) => f.path === '/index.html');
      expect(spaIndex).toBeDefined();
      const spaIndexHtml = Buffer.from(spaIndex!.content_base64, 'base64').toString('utf8');
      expect(spaIndexHtml).not.toContain('Lincoln');
      expect(spaBundle.files.some((f) => f.path.startsWith('/assets/') && f.path.endsWith('.js'))).toBe(true);
      for (const file of spaBundle.files) {
        expect(await computeCloudflareAssetHash(file.content_base64, file.path)).toBe(file.hash);
      }

      // Boot the actual packaged kinloom-worker-v0.99.1.mjs inside a real Miniflare workerd instance!
      bundledMf = new Miniflare({
        modules: true,
        modulesRoot: tmpOut,
        compatibilityDate: '2026-03-24',
        scriptPath: packaged.worker_bundle,
        d1Databases: { DB: 'bundled-worker-e2e-db' },
        r2Buckets: ['MEDIA_BUCKET'],
        bindings: {
          SESSION_SECRET: 'bundled-worker-miniflare-session-secret-32chars',
          ARCHIVE_MODE: 'public',
        },
      });
      const bundledDb = (await bundledMf.getD1Database('DB')) as unknown as D1Database;
      await persistSiteRuntimeConfig(
        bundledDb,
        {
          siteConfig: parseKinloomConfig({
            schemaVersion: 1,
            site: {
              title: 'Bundled Workerd Family Archive',
              familyName: 'Workerd',
              gedcomSourceName: 'WORKERD_ARCHIVE',
            },
          }),
          workerOptions: {
            archiveMode: 'public',
            enabledBuiltinPluginIds: [RECIPES_PLUGIN_ID],
          },
          updatedAt: '2026-11-29T03:30:00Z',
        },
        { createTableIfMissing: true }
      );

      const mfHealth = await bundledMf.dispatchFetch('https://workerd.archive.example/api/health');
      expect(mfHealth.status).toBe(200);
      expect(await mfHealth.json()).toMatchObject({ ok: true, status: 'ok' });

      const mfSiteCfg = await bundledMf.dispatchFetch('https://workerd.archive.example/api/site-config');
      expect(mfSiteCfg.status).toBe(200);
      const mfSiteCfgBody = (await mfSiteCfg.json()) as {
        siteConfig: KinloomSiteConfig;
        enabledServerPlugins: string[];
      };
      expect(mfSiteCfgBody.siteConfig.site.title).toBe('Bundled Workerd Family Archive');
      expect(mfSiteCfgBody.enabledServerPlugins).toEqual([
        RECIPES_PLUGIN_ID,
        MCP_SERVER_PLUGIN_ID,
        WEEKLY_DIGEST_PLUGIN_ID,
      ]);

      // Enable brand.dynamicOg: true on the standard bundle (which omits ogImageRasterizer)
      // and confirm /og/site.png returns explicit x-kinloom-og-fallback: missing-rasterizer
      await persistSiteRuntimeConfig(
        bundledDb,
        {
          siteConfig: parseKinloomConfig({
            schemaVersion: 1,
            site: {
              title: 'Bundled Workerd Family Archive',
              familyName: 'Workerd',
              gedcomSourceName: 'WORKERD_ARCHIVE',
            },
            brand: { dynamicOg: true },
          }),
          workerOptions: {
            archiveMode: 'public',
            enabledBuiltinPluginIds: [RECIPES_PLUGIN_ID],
          },
          updatedAt: '2026-11-29T03:31:00Z',
        },
        { createTableIfMissing: true }
      );
      const mfStandardOg = await bundledMf.dispatchFetch('https://workerd.archive.example/og/site.png', {
        redirect: 'manual',
      });
      expect(mfStandardOg.status).toBe(302);
      expect(mfStandardOg.headers.get('x-kinloom-og-fallback')).toBe('missing-rasterizer');

      // Boot the packaged dynamic-og variant + resvg.wasm inside real Miniflare workerd (no nodejs_compat)
      const dynamicOgDir = mkdtempSync(join(tmpdir(), 'kinloom-rel-dynog-'));
      let dynamicOgMf: Miniflare | null = null;
      try {
        const dynamicOgScriptPath = join(dynamicOgDir, 'kinloom-worker.mjs');
        copyFileSync(packaged.dynamic_og_worker_bundle, dynamicOgScriptPath);
        copyFileSync(packaged.dynamic_og_wasm, join(dynamicOgDir, 'resvg.wasm'));

        dynamicOgMf = new Miniflare({
          modules: true,
          modulesRules: [{ type: 'CompiledWasm', include: ['**/*.wasm'] }],
          modulesRoot: dynamicOgDir,
          compatibilityDate: '2026-03-24',
          scriptPath: dynamicOgScriptPath,
          d1Databases: { DB: 'bundled-dynamic-og-e2e-db' },
          r2Buckets: ['MEDIA_BUCKET'],
          bindings: {
            SESSION_SECRET: 'bundled-dynamic-og-miniflare-session-secret-32chars',
            ARCHIVE_MODE: 'public',
          },
        });
        const dynamicOgDb = (await dynamicOgMf.getD1Database('DB')) as unknown as D1Database;
        await persistSiteRuntimeConfig(
          dynamicOgDb,
          {
            siteConfig: parseKinloomConfig({
              schemaVersion: 1,
              site: {
                title: 'Dynamic OG Workerd Family Archive',
                familyName: 'Workerd',
                gedcomSourceName: 'WORKERD_ARCHIVE',
              },
              brand: { dynamicOg: true },
            }),
            workerOptions: {
              archiveMode: 'public',
              hasOgImageRasterizer: true,
            },
            updatedAt: '2026-11-29T03:30:00Z',
          },
          { createTableIfMissing: true }
        );

        const dynOgRes = await dynamicOgMf.dispatchFetch('https://workerd.archive.example/og/site.png');
        expect(dynOgRes.status).toBe(200);
        expect(dynOgRes.headers.get('content-type')).toBe('image/png');
        expect(dynOgRes.headers.get('x-kinloom-og-fallback')).toBeNull();
        const dynOgBytes = new Uint8Array(await dynOgRes.arrayBuffer());
        expect(Array.from(dynOgBytes.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const pngView = new DataView(dynOgBytes.buffer, dynOgBytes.byteOffset, dynOgBytes.byteLength);
        expect(pngView.getUint32(16, false)).toBe(1200);
        expect(pngView.getUint32(20, false)).toBe(630);
      } finally {
        if (dynamicOgMf) {
          await dynamicOgMf.dispose();
        }
        rmSync(dynamicOgDir, { recursive: true, force: true });
      }

      const manifestJson = JSON.parse(readFileSync(packaged.release_manifest, 'utf8')) as {
        worker_bundle: { filename: string; sha256: string };
        worker_variants: {
          standard: { filename: string; sha256: string };
          'dynamic-og': {
            filename: string;
            sha256: string;
            wasm_module: { module_name: string; filename: string; sha256: string };
          };
        };
        spa_assets_bundle: { filename: string; sha256: string; file_count: number };
        migrations_manifest: { names: string[] };
      };
      expect(manifestJson.worker_bundle.filename).toBe('kinloom-worker-v0.99.1.mjs');
      expect(manifestJson.worker_variants.standard.filename).toBe('kinloom-worker-v0.99.1.mjs');
      expect(manifestJson.worker_variants.standard.sha256).toBe(packaged.worker_bundle_sha256);
      expect(manifestJson.worker_variants['dynamic-og'].filename).toBe(
        'kinloom-worker-dynamic-og-v0.99.1.mjs'
      );
      expect(manifestJson.worker_variants['dynamic-og'].sha256).toBe(
        packaged.dynamic_og_worker_bundle_sha256
      );
      expect(manifestJson.worker_variants['dynamic-og'].wasm_module).toEqual({
        module_name: 'resvg.wasm',
        filename: 'kinloom-resvg-v0.99.1.wasm',
        sha256: packaged.dynamic_og_wasm_sha256,
      });
      expect(manifestJson.spa_assets_bundle.filename).toBe('kinloom-spa-assets-v0.99.1.json');
      expect(manifestJson.migrations_manifest.names).toContain('0009_site_updates.sql');
      expect(manifestJson.migrations_manifest.names).toContain('0010_site_update_runtime.sql');
      const sums = readFileSync(packaged.checksums, 'utf8');
      expect(sums).toContain('kinloom-worker-v0.99.1.mjs');
      expect(sums).toContain('kinloom-worker-dynamic-og-v0.99.1.mjs');
      expect(sums).toContain('kinloom-resvg-v0.99.1.wasm');
      expect(sums).toContain('kinloom-spa-assets-v0.99.1.json');
      expect(sums).toContain('kinloom-migrations-v0.99.1.json');
    } finally {
      if (bundledMf) {
        await bundledMf.dispose();
      }
      rmSync(tmpOut, { recursive: true, force: true });
    }
  }, 45_000);

  it('validates GitHub CDN redirects, preserves SPA not_found_handling + json/secret_key bindings, persists siteOrigin for scheduled() health probes, and logs/records scheduled() failures', async () => {
    const db = (await mf.getD1Database('DB')) as unknown as D1Database;
    const bucket = (await mf.getR2Bucket('MEDIA_BUCKET')) as unknown as R2Bucket;
    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));

    // 1) runtimeConfigStore siteOrigin parsing (valid HTTPS, null, invalid)
    await persistSiteRuntimeConfig(
      db,
      {
        siteConfig: SYNTHETIC_SITE_CONFIG,
        workerOptions: { siteOrigin: 'https://archive.example.com/some/path' },
        updatedAt: '2026-11-29T03:00:00Z',
      },
      { createTableIfMissing: true }
    );
    expect((await loadSiteRuntimeConfig(db))?.workerOptions.siteOrigin).toBe('https://archive.example.com');

    await persistSiteRuntimeConfig(db, {
      siteConfig: SYNTHETIC_SITE_CONFIG,
      workerOptions: { siteOrigin: null },
      updatedAt: '2026-11-29T03:01:00Z',
    });
    expect((await loadSiteRuntimeConfig(db))?.workerOptions.siteOrigin).toBeNull();

    await db
      .prepare('UPDATE site_runtime_config SET worker_options_json = ? WHERE id = 1')
      .bind(JSON.stringify({ siteOrigin: 'not-a-valid-url' }))
      .run();
    expect((await loadSiteRuntimeConfig(db))?.workerOptions.siteOrigin).toBeUndefined();

    // 2) Redirect validation on provenance, bundle, SPA assets, and migrations + version metadata fields
    const bundleSha = await computeSha256Hex(SAMPLE_WORKER_BUNDLE);
    const indexB64 = Buffer.from('<!doctype html><title>Archive</title>').toString('base64');
    const indexHash = await computeCloudflareAssetHash(indexB64, '/index.html');
    const spaPayload = JSON.stringify({
      schema_version: 1,
      version: '0.99.2',
      tag: 'v0.99.2',
      files: [
        {
          path: '/index.html',
          hash: indexHash,
          size: 37,
          content_type: 'text/html; charset=utf-8',
          sha256: await computeSha256Hex('<!doctype html><title>Archive</title>'),
          content_base64: indexB64,
        },
      ],
    });
    const spaSha = await computeSha256Hex(spaPayload);
    const migSql = 'CREATE TABLE IF NOT EXISTS site_audit_probe (id INTEGER PRIMARY KEY);';
    const migSha = await computeSha256Hex(migSql);
    const migPayload = JSON.stringify({
      version: '0.99.2',
      tag: 'v0.99.2',
      migrations: [{ name: '0011_probe.sql', sha256: migSha, sql: migSql }],
    });

    const withRedirectUrl = (res: Response, finalUrl: string): Response => {
      Object.defineProperty(res, 'url', { value: finalUrl });
      return res;
    };

    let uploadedMetadata: Record<string, unknown> | null = null;
    const makeRedirectFetch = (
      overrides: Partial<Record<'mig' | 'prov' | 'bundle' | 'spa', string>>
    ): typeof fetch => {
      return async (input, init) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.endsWith('.intoto.jsonl')) {
          return withRedirectUrl(
            new Response(VALID_PROVENANCE_JSONL, { status: 200 }),
            overrides.prov ?? 'https://release-assets.githubusercontent.com/r/kinloom-v0.99.2.intoto.jsonl'
          );
        }
        if (url.endsWith('kinloom-migrations-v0.99.2.json')) {
          return withRedirectUrl(
            new Response(migPayload, { status: 200 }),
            overrides.mig ?? 'https://objects.githubusercontent.com/r/kinloom-migrations-v0.99.2.json'
          );
        }
        if (url.endsWith('kinloom-worker-v0.99.2.mjs')) {
          return withRedirectUrl(
            new Response(SAMPLE_WORKER_BUNDLE, { status: 200 }),
            overrides.bundle ?? 'https://release-assets.githubusercontent.com/r/kinloom-worker-v0.99.2.mjs'
          );
        }
        if (url.endsWith('kinloom-spa-assets-v0.99.2.json')) {
          return withRedirectUrl(
            new Response(spaPayload, { status: 200 }),
            overrides.spa ?? 'https://objects.githubusercontent.com/r/kinloom-spa-assets-v0.99.2.json'
          );
        }
        if (method === 'POST' && url.endsWith('/assets-upload-session')) {
          return new Response(JSON.stringify({ success: true, result: { jwt: 'jwt_done', buckets: [] } }), {
            status: 200,
          });
        }
        if (method === 'POST' && url.endsWith('/versions')) {
          const fd = init?.body as FormData;
          const metaFile = fd.get('metadata') as Blob;
          uploadedMetadata = JSON.parse(await metaFile.text()) as Record<string, unknown>;
          return new Response(JSON.stringify({ success: true, result: { id: 'ver_cdn_ok' } }), {
            status: 200,
          });
        }
        if (method === 'POST' && url.endsWith('/deployments')) {
          return new Response(JSON.stringify({ success: true, result: { id: 'dep_cdn_ok' } }), {
            status: 200,
          });
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`);
      };
    };

    const baseRelease: SiteUpdateReleaseInfo = {
      version: '0.99.2',
      tag: 'v0.99.2',
      published_at: '2026-11-29T03:00:00Z',
      bump_kind: 'patch',
      summary: 'CDN redirect test',
      highlights: [],
      sha256: bundleSha,
      provenance_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.2/kinloom-v0.99.2.intoto.jsonl',
      release_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.99.2',
      bundle_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.2/kinloom-worker-v0.99.2.mjs',
      spa_assets_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.2/kinloom-spa-assets-v0.99.2.json',
      spa_assets_sha256: spaSha,
      migrations_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.2/kinloom-migrations-v0.99.2.json',
      requires_migrations: ['0011_probe.sql'],
      breaking_notes: null,
    };

    const makeAdapter = (fetchImpl: typeof fetch) =>
      new CloudflareWorkersSelfUpdateAdapter({
        db,
        bucket,
        clock,
        currentVersion: '0.99.1',
        credentials: { accountId: 'acc_cdn', scriptName: 'kinloom-cdn', apiToken: 'tok_cdn' },
        healthCheckOrigin: 'https://archive.example.com',
        fetchImpl,
      });

    // GitHub release-assets + objects CDN redirects succeed, and metadata preserves json/secret_key + SPA not_found_handling
    const okMig = await makeAdapter(makeRedirectFetch({})).runMigrations({
      migrations: ['0011_probe.sql'],
      release: baseRelease,
    });
    expect(okMig.ok).toBe(true);

    const okApply = await makeAdapter(makeRedirectFetch({})).applyRelease({
      release: baseRelease,
      checkpoint: null,
    });
    expect(okApply.ok).toBe(true);
    expect(uploadedMetadata).toMatchObject({
      keep_bindings: expect.arrayContaining(['json', 'secret_key', 'd1', 'r2_bucket']),
      assets: {
        jwt: 'jwt_done',
        config: {
          run_worker_first: true,
          not_found_handling: 'single-page-application',
        },
      },
    });

    // Untrusted redirect on each of the 4 download endpoints is blocked
    const badMig = await makeAdapter(
      makeRedirectFetch({ mig: 'https://evil.example.com/m.json' })
    ).runMigrations({
      migrations: ['0011_probe.sql'],
      release: baseRelease,
    });
    expect(badMig.ok).toBe(false);
    expect(badMig.detail).toContain('Untrusted redirected migrations manifest URL');

    const badProv = await makeAdapter(
      makeRedirectFetch({ prov: 'https://evil.example.com/p.jsonl' })
    ).applyRelease({
      release: baseRelease,
      checkpoint: null,
    });
    expect(badProv.ok).toBe(false);
    expect(badProv.detail).toContain('Untrusted redirected SLSA provenance URL');

    const badBundle = await makeAdapter(
      makeRedirectFetch({ bundle: 'https://evil.example.com/w.mjs' })
    ).applyRelease({
      release: baseRelease,
      checkpoint: null,
    });
    expect(badBundle.ok).toBe(false);
    expect(badBundle.detail).toContain('Untrusted redirected Worker bundle URL');

    const badSpa = await makeAdapter(
      makeRedirectFetch({ spa: 'https://evil.example.com/spa.json' })
    ).applyRelease({
      release: baseRelease,
      checkpoint: null,
    });
    expect(badSpa.ok).toBe(false);
    expect(badSpa.detail).toContain('Untrusted redirected SPA assets URL');

    // 3) Persisted siteOrigin from HTTPS fetch() is reused by scheduled() when SITE_ORIGIN env var is absent,
    //    and scheduled() logs structured diagnostics + persists failed runs on thrown errors.
    const [majorPart = '0', minorPart = '0', patchPart = '0'] = KINLOOM_WORKER_VERSION.split('.');
    const nextPatch = `${majorPart}.${minorPart}.${Number(patchPart) + 1}`;
    const patchTag = `v${nextPatch}`;
    const probedUrls: string[] = [];
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const originWorker = createCloudflareWorker({
        siteConfig: SYNTHETIC_SITE_CONFIG,
        clock,
        siteUpdateFetch: async (input, init) => {
          const url = String(input);
          const method = (init?.method ?? 'GET').toUpperCase();
          if (url.includes('api.github.com')) {
            return new Response('rate limited', { status: 403 });
          }
          if (url.endsWith('/releases/latest')) {
            return new Response(null, {
              status: 302,
              headers: { location: `https://github.com/Tiberriver256/kinloom/releases/tag/${patchTag}` },
            });
          }
          if (url.endsWith(`kinloom-release-manifest-${patchTag}.json`)) {
            return new Response(
              JSON.stringify({
                worker_bundle: { filename: `kinloom-worker-${patchTag}.mjs`, sha256: bundleSha },
                migrations_manifest: { names: [] },
              }),
              { status: 200 }
            );
          }
          if (url.endsWith('.intoto.jsonl')) {
            return new Response(VALID_PROVENANCE_JSONL, { status: 200 });
          }
          if (url.endsWith(`kinloom-worker-${patchTag}.mjs`)) {
            return new Response(SAMPLE_WORKER_BUNDLE, { status: 200 });
          }
          if (method === 'GET' && url.endsWith('/deployments')) {
            return new Response(
              JSON.stringify({
                success: true,
                result: { deployments: [{ versions: [{ version_id: 'ver_prev_origin', percentage: 100 }] }] },
              }),
              { status: 200 }
            );
          }
          if (method === 'POST' && url.endsWith('/versions')) {
            return new Response(JSON.stringify({ success: true, result: { id: 'ver_next_origin' } }), {
              status: 200,
            });
          }
          if (method === 'POST' && url.endsWith('/deployments')) {
            return new Response(JSON.stringify({ success: true, result: { id: 'dep_next_origin' } }), {
              status: 200,
            });
          }
          if (url.endsWith('/api/health')) {
            probedUrls.push(url);
            return new Response(JSON.stringify({ status: 'ok' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          throw new Error(`Unexpected originWorker fetch: ${method} ${url}`);
        },
      });

      const envNoSiteOrigin: KinloomWorkerEnv = {
        DB: db,
        MEDIA_BUCKET: bucket,
        SESSION_SECRET: 'test-session-secret-32-chars-minimum',
        CLOUDFLARE_ACCOUNT_ID: 'acc_origin',
        CLOUDFLARE_WORKER_SCRIPT_NAME: 'kinloom-origin',
        CLOUDFLARE_WORKERS_API_TOKEN: 'tok_origin',
      };

      // Serve one HTTPS request so siteOrigin persists into site_runtime_config
      const healthRes = await originWorker.fetch(
        new Request('https://family-test.example.org/api/health'),
        envNoSiteOrigin
      );
      expect(healthRes.status).toBe(200);
      expect((await loadSiteRuntimeConfig(db))?.workerOptions.siteOrigin).toBe(
        'https://family-test.example.org'
      );

      await db
        .prepare(
          `INSERT INTO site_update_policy (id, mode, channel, auto_backup_before_update, auto_rollback_on_health_failure, maintenance_window_utc)
           VALUES (1, 'patch_only', 'stable', 1, 1, '03:00-05:00')
           ON CONFLICT(id) DO UPDATE SET mode = excluded.mode, maintenance_window_utc = excluded.maintenance_window_utc`
        )
        .run();

      // Run scheduled() WITHOUT SITE_ORIGIN -> probes persisted https://family-test.example.org/api/health (not localhost!)
      await originWorker.scheduled!(makeController(), envNoSiteOrigin);
      expect(probedUrls).toEqual(['https://family-test.example.org/api/health']);
      expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining('"outcome":"applied"'));

      // Throwing scheduled() error is caught, logged via console.error, and persisted to site_update_runs
      const failingWorker = createCloudflareWorker({
        siteConfig: SYNTHETIC_SITE_CONFIG,
        clock: new FixedClock(new Date('2026-11-29T03:45:00Z')),
        siteUpdateFetch: async () => {
          throw new Error('simulated network outage');
        },
      });
      await failingWorker.scheduled!(makeController(), envNoSiteOrigin);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('SCHEDULED_UPDATE_EXCEPTION'));
      const failedRun = await db
        .prepare(
          'SELECT status, error_message FROM site_update_runs WHERE run_id LIKE ? ORDER BY started_at DESC LIMIT 1'
        )
        .bind('upd_%_err')
        .first<{ status: string; error_message: string }>();
      expect(failedRun?.status).toBe('failed');
      expect(failedRun?.error_message).toContain('simulated network outage');
    } finally {
      infoSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it('selects dynamic-og vs standard release variants, uploads multi-module WASM FormData, and fails closed when dynamic-og metadata is missing', async () => {
    const db = (await mf.getD1Database('DB')) as unknown as D1Database;
    const bucket = (await mf.getR2Bucket('MEDIA_BUCKET')) as unknown as R2Bucket;
    const clock = new FixedClock(new Date('2026-11-29T03:30:00Z'));

    const standardScriptBytes = new TextEncoder().encode(
      'export default { fetch() { return new Response("standard"); } };'
    );
    const dynamicOgScriptBytes = new TextEncoder().encode(
      'import wasm from "./resvg.wasm"; export default { fetch() { return new Response(String(Boolean(wasm))); } };'
    );
    const wasmBytes = Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    const standardSha = await computeSha256Hex(standardScriptBytes);
    const dynamicOgSha = await computeSha256Hex(dynamicOgScriptBytes);
    const wasmSha = await computeSha256Hex(wasmBytes);

    const makeDsseLine = (subjects: ReadonlyArray<{ name: string; sha256: string }>) =>
      JSON.stringify({
        dsseEnvelope: {
          payload: Buffer.from(
            JSON.stringify({
              _type: 'https://in-toto.io/Statement/v1',
              subject: subjects.map((s) => ({ name: s.name, digest: { sha256: s.sha256 } })),
            }),
            'utf8'
          ).toString('base64'),
        },
      });

    const fullProvenance = makeDsseLine([
      { name: 'kinloom-worker-v0.99.3.mjs', sha256: standardSha },
      { name: 'kinloom-worker-dynamic-og-v0.99.3.mjs', sha256: dynamicOgSha },
      { name: 'kinloom-resvg-v0.99.3.wasm', sha256: wasmSha },
    ]);

    // 1) D1SiteUpdateAdapter.fetchLatestRelease discovers both variants even if dynamic-og asset appears first
    const discoveryAdapter = new D1SiteUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.99.2',
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/releases/latest')) {
          return new Response(
            JSON.stringify({
              tag_name: 'v0.99.3',
              name: 'Kinloom v0.99.3',
              body: '- Added dynamic-og variant',
              published_at: '2026-11-29T00:00:00Z',
              html_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.99.3',
              assets: [
                {
                  name: 'kinloom-worker-dynamic-og-v0.99.3.mjs',
                  browser_download_url:
                    'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.3/kinloom-worker-dynamic-og-v0.99.3.mjs',
                },
                {
                  name: 'kinloom-resvg-v0.99.3.wasm',
                  browser_download_url:
                    'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.3/kinloom-resvg-v0.99.3.wasm',
                },
                {
                  name: 'kinloom-worker-v0.99.3.mjs',
                  browser_download_url:
                    'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.3/kinloom-worker-v0.99.3.mjs',
                },
                {
                  name: 'kinloom-release-manifest-v0.99.3.json',
                  browser_download_url:
                    'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.3/kinloom-release-manifest-v0.99.3.json',
                },
                {
                  name: 'kinloom-v0.99.3.intoto.jsonl',
                  browser_download_url:
                    'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.3/kinloom-v0.99.3.intoto.jsonl',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.endsWith('kinloom-release-manifest-v0.99.3.json')) {
          return new Response(
            JSON.stringify({
              schema_version: 1,
              version: '0.99.3',
              tag: 'v0.99.3',
              worker_bundle: { filename: 'kinloom-worker-v0.99.3.mjs', sha256: standardSha },
              worker_variants: {
                standard: { filename: 'kinloom-worker-v0.99.3.mjs', sha256: standardSha },
                'dynamic-og': {
                  filename: 'kinloom-worker-dynamic-og-v0.99.3.mjs',
                  sha256: dynamicOgSha,
                  wasm_module: {
                    module_name: 'resvg.wasm',
                    filename: 'kinloom-resvg-v0.99.3.wasm',
                    sha256: wasmSha,
                  },
                },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        throw new Error(`Unexpected discovery fetch: ${url}`);
      },
    });

    const discoveredRelease = await discoveryAdapter.fetchLatestRelease('stable');
    expect(discoveredRelease).not.toBeNull();
    expect(discoveredRelease?.bundle_url).toContain('kinloom-worker-v0.99.3.mjs');
    expect(discoveredRelease?.sha256).toBe(standardSha);
    expect(discoveredRelease?.dynamic_og_bundle_url).toContain('kinloom-worker-dynamic-og-v0.99.3.mjs');
    expect(discoveredRelease?.dynamic_og_sha256).toBe(dynamicOgSha);
    expect(discoveredRelease?.dynamic_og_wasm_url).toContain('kinloom-resvg-v0.99.3.wasm');
    expect(discoveredRelease?.dynamic_og_wasm_sha256).toBe(wasmSha);
    expect(discoveredRelease?.dynamic_og_wasm_module_name).toBe('resvg.wasm');

    const dynamicOgSiteConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Dynamic OG Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
      },
      brand: { dynamicOg: true },
    });

    const createReleaseFetch = (opts?: {
      provenanceBody?: string;
      wasmOverrideBytes?: Uint8Array;
      onVersionForm?: (form: FormData) => void;
      downloadedUrls?: string[];
    }): typeof fetch => {
      return async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('.intoto.jsonl')) {
          return new Response(opts?.provenanceBody ?? fullProvenance, { status: 200 });
        }
        if (url.endsWith('kinloom-worker-v0.99.3.mjs')) {
          opts?.downloadedUrls?.push(url);
          return new Response(standardScriptBytes, { status: 200 });
        }
        if (url.endsWith('kinloom-worker-dynamic-og-v0.99.3.mjs')) {
          opts?.downloadedUrls?.push(url);
          return new Response(dynamicOgScriptBytes, { status: 200 });
        }
        if (url.endsWith('kinloom-resvg-v0.99.3.wasm')) {
          opts?.downloadedUrls?.push(url);
          return new Response(opts?.wasmOverrideBytes ?? wasmBytes, { status: 200 });
        }
        if (method === 'POST' && url.endsWith('/versions')) {
          opts?.onVersionForm?.(init?.body as FormData);
          return new Response(JSON.stringify({ success: true, result: { id: 'ver_dyn_og' } }), {
            status: 200,
          });
        }
        if (method === 'POST' && url.endsWith('/deployments')) {
          return new Response(JSON.stringify({ success: true, result: { id: 'dep_dyn_og' } }), {
            status: 200,
          });
        }
        throw new Error(`Unexpected applyRelease fetch: ${method} ${url}`);
      };
    };

    // 2) Archive with brand.dynamicOg: true uploads both kinloom-worker.mjs and resvg.wasm to /versions
    let dynamicOgForm: FormData | null = null;
    const dynamicOgDownloaded: string[] = [];
    const dynamicOgAdapter = new CloudflareWorkersSelfUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.99.2',
      credentials: { accountId: 'acc_og', scriptName: 'kinloom-og', apiToken: 'tok_og' },
      healthCheckOrigin: 'https://og.archive.example',
      siteConfig: dynamicOgSiteConfig,
      persistedWorkerOptions: { archiveMode: 'public', hasOgImageRasterizer: false },
      fetchImpl: createReleaseFetch({
        downloadedUrls: dynamicOgDownloaded,
        onVersionForm: (form) => {
          dynamicOgForm = form;
        },
      }),
    });

    const dynApply = await dynamicOgAdapter.applyRelease({
      release: discoveredRelease!,
      checkpoint: null,
    });
    expect(dynApply.ok).toBe(true);
    expect(dynApply.detail).toContain('(dynamic-og)');
    expect(dynamicOgDownloaded).toHaveLength(2);
    expect(dynamicOgDownloaded[0]).toContain('kinloom-worker-dynamic-og-v0.99.3.mjs');
    expect(dynamicOgDownloaded[1]).toContain('kinloom-resvg-v0.99.3.wasm');
    expect(dynamicOgForm).not.toBeNull();
    const scriptPart = dynamicOgForm!.get('kinloom-worker.mjs') as File | null;
    const wasmPart = dynamicOgForm!.get('resvg.wasm') as File | null;
    expect(scriptPart).not.toBeNull();
    expect(scriptPart!.type).toBe('application/javascript+module');
    expect(wasmPart).not.toBeNull();
    expect(wasmPart!.type).toBe('application/wasm');
    expect(new Uint8Array(await wasmPart!.arrayBuffer())).toEqual(wasmBytes);
    // Persisted runtime config records hasOgImageRasterizer: true
    expect((await loadSiteRuntimeConfig(db))?.workerOptions.hasOgImageRasterizer).toBe(true);

    // 3) Archive with brand.dynamicOg: false but hasOgImageRasterizer: true also selects dynamic-og
    let rasterizerOnlyForm: FormData | null = null;
    const rasterizerOnlyAdapter = new CloudflareWorkersSelfUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.99.2',
      credentials: { accountId: 'acc_og', scriptName: 'kinloom-og', apiToken: 'tok_og' },
      healthCheckOrigin: 'https://og.archive.example',
      siteConfig: SYNTHETIC_SITE_CONFIG,
      persistedWorkerOptions: { archiveMode: 'public', hasOgImageRasterizer: true },
      fetchImpl: createReleaseFetch({
        onVersionForm: (form) => {
          rasterizerOnlyForm = form;
        },
      }),
    });
    const rasterizerOnlyRes = await rasterizerOnlyAdapter.applyRelease({
      release: discoveredRelease!,
      checkpoint: null,
    });
    expect(rasterizerOnlyRes.ok).toBe(true);
    expect(rasterizerOnlyForm!.get('resvg.wasm')).not.toBeNull();

    // 4) Standard archive (brand.dynamicOg: false & hasOgImageRasterizer: false) downloads & uploads ONLY standard .mjs
    await persistSiteRuntimeConfig(
      db,
      {
        siteConfig: SYNTHETIC_SITE_CONFIG,
        workerOptions: { archiveMode: 'public', hasOgImageRasterizer: false },
        updatedAt: '2026-11-29T03:00:00Z',
      },
      { createTableIfMissing: true }
    );
    let standardForm: FormData | null = null;
    const standardDownloaded: string[] = [];
    const standardAdapter = new CloudflareWorkersSelfUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.99.2',
      credentials: { accountId: 'acc_std', scriptName: 'kinloom-std', apiToken: 'tok_std' },
      healthCheckOrigin: 'https://std.archive.example',
      siteConfig: SYNTHETIC_SITE_CONFIG,
      persistedWorkerOptions: { archiveMode: 'public', hasOgImageRasterizer: false },
      fetchImpl: createReleaseFetch({
        downloadedUrls: standardDownloaded,
        onVersionForm: (form) => {
          standardForm = form;
        },
      }),
    });
    const stdApply = await standardAdapter.applyRelease({
      release: discoveredRelease!,
      checkpoint: null,
    });
    expect(stdApply.ok).toBe(true);
    expect(stdApply.detail).not.toContain('(dynamic-og)');
    expect(standardDownloaded).toHaveLength(1);
    expect(standardDownloaded[0]).toContain('kinloom-worker-v0.99.3.mjs');
    expect(standardForm!.get('kinloom-worker.mjs')).not.toBeNull();
    expect(standardForm!.get('resvg.wasm')).toBeNull();

    // 5) Fails closed when dynamic-og archive targets a release missing dynamic-og metadata
    const releaseWithoutDynamicOg: SiteUpdateReleaseInfo = {
      version: '0.99.3',
      tag: 'v0.99.3',
      published_at: '2026-11-29T00:00:00Z',
      bump_kind: 'patch',
      summary: 'Legacy release without dynamic-og variant',
      highlights: [],
      sha256: standardSha,
      provenance_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.3/kinloom-v0.99.3.intoto.jsonl',
      release_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.99.3',
      bundle_url:
        'https://github.com/Tiberriver256/kinloom/releases/download/v0.99.3/kinloom-worker-v0.99.3.mjs',
      requires_migrations: [],
      breaking_notes: null,
    };
    const missingVariantRes = await dynamicOgAdapter.applyRelease({
      release: releaseWithoutDynamicOg,
      checkpoint: null,
    });
    expect(missingVariantRes.ok).toBe(false);
    expect(missingVariantRes.detail).toContain('dynamic-og');
    expect(missingVariantRes.detail).toContain('Refusing to fall back to the standard bundle');

    // 6) Fails closed when SLSA provenance omits the WASM module digest
    const provenanceMissingWasm = makeDsseLine([
      { name: 'kinloom-worker-dynamic-og-v0.99.3.mjs', sha256: dynamicOgSha },
    ]);
    const missingWasmProvAdapter = new CloudflareWorkersSelfUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.99.2',
      credentials: { accountId: 'acc_og', scriptName: 'kinloom-og', apiToken: 'tok_og' },
      healthCheckOrigin: 'https://og.archive.example',
      siteConfig: dynamicOgSiteConfig,
      fetchImpl: createReleaseFetch({ provenanceBody: provenanceMissingWasm }),
    });
    const missingWasmProvRes = await missingWasmProvAdapter.applyRelease({
      release: discoveredRelease!,
      checkpoint: null,
    });
    expect(missingWasmProvRes.ok).toBe(false);
    expect(missingWasmProvRes.detail).toContain('SLSA provenance');

    // 7) Fails closed when downloaded WASM bytes do not match manifest SHA-256
    const badWasmBytesAdapter = new CloudflareWorkersSelfUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.99.2',
      credentials: { accountId: 'acc_og', scriptName: 'kinloom-og', apiToken: 'tok_og' },
      healthCheckOrigin: 'https://og.archive.example',
      siteConfig: dynamicOgSiteConfig,
      fetchImpl: createReleaseFetch({
        wasmOverrideBytes: Uint8Array.from([0xde, 0xad, 0xbe, 0xef]),
      }),
    });
    const badWasmRes = await badWasmBytesAdapter.applyRelease({
      release: discoveredRelease!,
      checkpoint: null,
    });
    expect(badWasmRes.ok).toBe(false);
    expect(badWasmRes.detail).toContain('dynamic-OG WASM SHA-256 checksum mismatch');
  });
});
