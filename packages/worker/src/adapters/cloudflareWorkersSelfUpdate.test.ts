import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SiteUpdateReleaseInfo } from '@kinloom/core';
import { FixedClock, SiteUpdateService } from '@kinloom/server';
import { createSyntheticSiteConfig } from '@kinloom/server/testing';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCloudflareWorker, KINLOOM_WORKER_VERSION } from '../index.js';
import type { D1Database, KinloomWorkerEnv, R2Bucket, ScheduledController } from '../types.js';
import {
  CLOUDFLARE_WORKERS_SECRET_KEYS,
  CloudflareWorkersSelfUpdateAdapter,
  computeSha256Hex,
  isAllowedReleaseUrl,
  resolveCloudflareWorkersCredentials,
  SITE_UPDATE_SETTINGS_PLUGIN_ID,
  validateAdditiveMigrationSql,
} from './cloudflareWorkersSelfUpdate.js';
import { D1PluginSettingsStore } from './d1PluginSettingsStore.js';
import { D1SiteUpdateAdapter } from './d1SiteUpdateStore.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const MIGRATION_0001 = readFileSync(resolve(THIS_DIR, '../../migrations/0001_initial.sql'), 'utf8');
const MIGRATION_0004 = readFileSync(resolve(THIS_DIR, '../../migrations/0004_plugin_settings.sql'), 'utf8');
const MIGRATION_0009 = readFileSync(resolve(THIS_DIR, '../../migrations/0009_site_updates.sql'), 'utf8');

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

describe('CloudflareWorkersSelfUpdateAdapter & scheduled() auto-updates', () => {
  const mf = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response("ok"); } };',
    d1Databases: { DB: 'test-cf-self-update-db', LEGACY_DB: 'test-cf-legacy-db' },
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
  });

  beforeEach(async () => {
    await db.prepare('DELETE FROM site_update_policy').run();
    await db.prepare('DELETE FROM site_update_checkpoints').run();
    await db.prepare('DELETE FROM site_update_runs').run();
    await db.prepare('DELETE FROM plugin_setting_secrets').run();
    await db.prepare('DROP TABLE IF EXISTS site_update_smoke_table').run();
  });

  afterAll(async () => {
    await mf.dispose();
  });

  it('resolves Cloudflare Workers credentials from encrypted plugin_setting_secrets with env fallback', async () => {
    const settingsStore = new D1PluginSettingsStore(db);

    expect(await resolveCloudflareWorkersCredentials({}, settingsStore)).toBeNull();
    expect(isAllowedReleaseUrl('not-a-url')).toBe(false);

    // Env-only credentials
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

    // Encrypted plugin_setting_secrets override env
    await settingsStore.savePluginSettings({
      pluginId: SITE_UPDATE_SETTINGS_PLUGIN_ID,
      values: {},
      secretMutations: [
        { key: CLOUDFLARE_WORKERS_SECRET_KEYS.accountId, action: 'set', value: 'acc_secret' },
        { key: CLOUDFLARE_WORKERS_SECRET_KEYS.scriptName, action: 'set', value: 'kinloom-secret' },
        { key: CLOUDFLARE_WORKERS_SECRET_KEYS.apiToken, action: 'set', value: 'tok_secret' },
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
              names: ['0009_site_updates.sql', '0010_smoke_additive.sql'],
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
            migrations: [{ name: '0010_smoke_additive.sql', sha256: migSha, sql: ADDITIVE_MIGRATION_SQL }],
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
        const metadata = JSON.parse(await metadataBlob.text()) as { keep_bindings: string[] };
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
    expect(checked.available_release?.requires_migrations).toEqual(['0010_smoke_additive.sql']);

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

  it('covers adapter failure branches, legacy D1 schema fallback, and release artifact packaging', async () => {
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

    // D1SiteUpdateAdapter legacy schema fallback (table without worker_version_id column) + manifest error branches + runMigrations without custom hook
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

    // Smoke-test release packaging CLI script (Pillar 1)
    const tmpOut = mkdtempSync(join(tmpdir(), 'kinloom-rel-pkg-'));
    try {
      const stdout = execFileSync(
        process.execPath,
        [
          resolve(THIS_DIR, '../../../../scripts/package-worker-release.mjs'),
          '--version',
          '0.97.1',
          '--out-dir',
          tmpOut,
        ],
        { encoding: 'utf8' }
      );
      const packaged = JSON.parse(stdout) as {
        tag: string;
        worker_bundle_sha256: string;
        release_manifest: string;
        checksums: string;
      };
      expect(packaged.tag).toBe('v0.97.1');
      expect(packaged.worker_bundle_sha256).toMatch(/^[a-f0-9]{64}$/);
      const manifestJson = JSON.parse(readFileSync(packaged.release_manifest, 'utf8')) as {
        worker_bundle: { filename: string; sha256: string };
        migrations_manifest: { names: string[] };
      };
      expect(manifestJson.worker_bundle.filename).toBe('kinloom-worker-v0.97.1.mjs');
      expect(manifestJson.migrations_manifest.names).toContain('0009_site_updates.sql');
      const sums = readFileSync(packaged.checksums, 'utf8');
      expect(sums).toContain('kinloom-worker-v0.97.1.mjs');
      expect(sums).toContain('kinloom-migrations-v0.97.1.json');
    } finally {
      rmSync(tmpOut, { recursive: true, force: true });
    }
  });
});
