import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FixedClock, SiteUpdateService } from '@kinloom/server';
import { afterAll, describe, expect, it } from 'vitest';
import { createMiniflareWorker } from '../testing/createMiniflareWorker.js';
import type { D1Database, R2Bucket } from '../types.js';
import { D1SiteUpdateAdapter } from './d1SiteUpdateStore.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const MIGRATION_0001 = readFileSync(resolve(THIS_DIR, '../../migrations/0001_initial.sql'), 'utf8');
const MIGRATION_0009 = readFileSync(resolve(THIS_DIR, '../../migrations/0009_site_updates.sql'), 'utf8');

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

describe('D1SiteUpdateAdapter (Miniflare D1 + R2)', () => {
  const mf = createMiniflareWorker({
    d1Databases: { DB: 'test-site-updates-db', EMPTY_DB: 'test-site-updates-empty' },
    r2Buckets: ['MEDIA_BUCKET'],
  });

  afterAll(async () => {
    await mf.dispose();
  });

  it('persists policy, R2 pre-update backup checkpoints, and run history in real Miniflare D1 + R2', async () => {
    const db = (await mf.getD1Database('DB')) as unknown as D1Database;
    const bucket = (await mf.getR2Bucket('MEDIA_BUCKET')) as unknown as R2Bucket;
    await applySqlScript(db, MIGRATION_0001);
    await applySqlScript(db, MIGRATION_0009);

    const clock = new FixedClock(new Date('2026-11-29T12:00:00Z'));
    let deployedVersion = '0.91.0';
    const adapter = new D1SiteUpdateAdapter({
      db,
      bucket,
      clock,
      currentVersion: '0.91.0',
      fetchImpl: async function (this: unknown) {
        if (this instanceof D1SiteUpdateAdapter) {
          throw new TypeError('Illegal invocation: function called with incorrect this reference.');
        }
        return new Response(
          JSON.stringify({
            tag_name: 'v0.91.1',
            name: 'Kinloom v0.91.1 — Patch release',
            body: '- Faster live search\n* Signed SLSA provenance',
            published_at: '2026-11-29T11:00:00Z',
            html_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.91.1',
            assets: [
              {
                name: 'kinloom-v0.91.1.intoto.jsonl',
                browser_download_url:
                  'https://github.com/Tiberriver256/kinloom/releases/download/v0.91.1/kinloom-v0.91.1.intoto.jsonl',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
      deployHook: {
        async applyRelease({ release }) {
          deployedVersion = release.version;
          return { ok: true, detail: `Activated Worker version v${release.version}.` };
        },
        async verifyPostUpdateHealth(targetVersion) {
          return { ok: true, detail: `Health probe OK on v${targetVersion}.` };
        },
        async rollbackToCheckpoint({ checkpoint }) {
          deployedVersion = checkpoint.from_version;
          return { ok: true, detail: `Restored Worker version v${checkpoint.from_version}.` };
        },
      },
    });

    const service = new SiteUpdateService(adapter, clock);
    const checked = await service.checkForUpdates();
    expect(checked.available_release?.version).toBe('0.91.1');
    expect(checked.available_release?.provenance_url).toContain('.intoto.jsonl');
    expect(checked.preflight_checks.every((c) => c.status === 'pass')).toBe(true);

    // Save policy in D1 (including false flags)
    await service.updatePolicy(
      {
        mode: 'minor_and_patch',
        channel: 'stable',
        auto_backup_before_update: false,
        auto_rollback_on_health_failure: false,
        maintenance_window_utc: '04:00-06:00',
      },
      'admin@example.com'
    );
    const reloadedPolicy = await adapter.getPolicy();
    expect(reloadedPolicy.mode).toBe('minor_and_patch');
    expect(reloadedPolicy.auto_backup_before_update).toBe(false);

    // Apply update -> creates R2 backup snapshot + D1 checkpoint + D1 run record
    const applied = await service.applyUpdate(
      { target_version: '0.91.1', create_backup: true, confirm_major_upgrade: false },
      'admin@example.com'
    );
    expect(applied.run.status).toBe('succeeded');
    expect(deployedVersion).toBe('0.91.1');
    expect(applied.status.checkpoints).toHaveLength(1);
    const cp = applied.status.checkpoints[0]!;
    expect(cp.backup_ref).toMatch(/^r2:\/\/backups\/updates\/chk_/);

    // Verify snapshot actually exists in R2
    const r2Key = cp.backup_ref.replace(/^r2:\/\//, '');
    const storedSnapshot = await bucket.get(r2Key);
    expect(storedSnapshot).not.toBeNull();
    const snapshotJson = JSON.parse(await storedSnapshot!.text()) as { from_version: string };
    expect(snapshotJson.from_version).toBe('0.91.0');

    // Rollback restores 0.91.0 and records rollback run in D1
    const rb = await service.rollback(
      { checkpoint_id: cp.checkpoint_id, restore_data_snapshot: false },
      'admin@example.com'
    );
    expect(rb.run.kind).toBe('rollback');
    expect(rb.run.status).toBe('succeeded');
    expect(deployedVersion).toBe('0.91.0');

    // Record a failed auto_policy run & verify corrupted steps_json fallback
    await adapter.recordRun({
      run_id: 'upd_failed_auto',
      kind: 'apply',
      status: 'failed',
      from_version: '0.91.0',
      to_version: '0.91.1',
      triggered_by: 'auto-update-policy',
      trigger_source: 'auto_policy',
      started_at: '2026-11-29T13:00:00Z',
      completed_at: '2026-11-29T13:00:05Z',
      checkpoint_id: null,
      error_message: 'Probe timeout',
      steps: [],
    });
    await db
      .prepare('UPDATE site_update_runs SET steps_json = ? WHERE run_id = ?')
      .bind('{invalid-json', 'upd_failed_auto')
      .run();
    const allRuns = await adapter.listRuns();
    expect(allRuns).toHaveLength(3);
    expect(allRuns.find((r) => r.run_id === 'upd_failed_auto')?.trigger_source).toBe('auto_policy');

    // Two checkpoints created within the exact same second (FixedClock) get unique random-suffixed IDs
    const cpA = await adapter.createCheckpoint({
      fromVersion: '0.91.0',
      targetVersion: '0.91.1',
      createdBy: 'admin@example.com',
    });
    const cpB = await adapter.createCheckpoint({
      fromVersion: '0.91.0',
      targetVersion: '0.91.1',
      createdBy: 'admin@example.com',
    });
    expect(cpA.checkpoint_id).not.toBe(cpB.checkpoint_id);
    expect(cpA.checkpoint_id).toMatch(/^chk_20261129120000_[0-9a-f-]{6}$/);
    expect(cpB.checkpoint_id).toMatch(/^chk_20261129120000_[0-9a-f-]{6}$/);
  });

  it('handles missing tables, non-OK feeds, major/unchanged releases, preflight without provenance, and rethrows unexpected DB errors', async () => {
    const emptyDb = (await mf.getD1Database('EMPTY_DB')) as unknown as D1Database;
    const bucket = (await mf.getR2Bucket('MEDIA_BUCKET')) as unknown as R2Bucket;
    const clock = new FixedClock(new Date('2026-11-29T12:00:00Z'));

    let nextPayload: Response = new Response('rate limited', { status: 403 });
    const adapter = new D1SiteUpdateAdapter({
      db: emptyDb,
      bucket,
      clock,
      currentVersion: '0.91.0',
      fetchImpl: async () => nextPayload,
    });

    expect(adapter.supportsLiveApply).toBe(false);
    expect(await adapter.fetchLatestRelease('stable')).toBeNull();

    // When api.github.com is rate-limited (403 on shared Worker IPs), falls back to un-rate-limited github.com redirect + release manifest
    const workerSha = 'a'.repeat(64);
    const spaSha = 'b'.repeat(64);
    const migrationsSha = 'c'.repeat(64);
    const fallbackAdapter = new D1SiteUpdateAdapter({
      db: emptyDb,
      bucket,
      clock,
      currentVersion: '0.95.0',
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes('api.github.com')) {
          return new Response('API rate limit exceeded', { status: 403 });
        }
        if (url.endsWith('kinloom-release-manifest-v0.95.1.json')) {
          const manifestRes = new Response(
            JSON.stringify({
              worker_bundle: { filename: 'kinloom-worker-v0.95.1.mjs', sha256: workerSha },
              spa_assets_bundle: { filename: 'kinloom-spa-assets-v0.95.1.json', sha256: spaSha },
              migrations_manifest: { sha256: migrationsSha, names: ['0010_site_update_runtime.sql'] },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
          Object.defineProperty(manifestRes, 'url', {
            value:
              'https://release-assets.githubusercontent.com/github-production-release-asset/1/kinloom-release-manifest-v0.95.1.json',
          });
          return manifestRes;
        }
        return new Response(null, {
          status: 302,
          headers: { location: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.95.1' },
        });
      },
    });
    const fallbackRelease = await fallbackAdapter.fetchLatestRelease('stable');
    expect(fallbackRelease?.version).toBe('0.95.1');
    expect(fallbackRelease?.bump_kind).toBe('patch');
    expect(fallbackRelease?.sha256).toBe(workerSha);
    expect(fallbackRelease?.spa_assets_sha256).toBe(spaSha);
    expect(fallbackRelease?.spa_assets_url).toBe(
      'https://github.com/Tiberriver256/kinloom/releases/download/v0.95.1/kinloom-spa-assets-v0.95.1.json'
    );
    expect(fallbackRelease?.bundle_url).toBe(
      'https://github.com/Tiberriver256/kinloom/releases/download/v0.95.1/kinloom-worker-v0.95.1.mjs'
    );
    expect(fallbackRelease?.migrations_url).toBe(
      'https://github.com/Tiberriver256/kinloom/releases/download/v0.95.1/kinloom-migrations-v0.95.1.json'
    );
    expect(fallbackRelease?.migrations_sha256).toBe(migrationsSha);
    expect(fallbackRelease?.requires_migrations).toEqual(['0010_site_update_runtime.sql']);
    expect(fallbackRelease?.provenance_url).toBe(
      'https://github.com/Tiberriver256/kinloom/releases/download/v0.95.1/kinloom-v0.95.1.intoto.jsonl'
    );

    // Redirected manifest to an untrusted origin is rejected cleanly
    const untrustedManifestAdapter = new D1SiteUpdateAdapter({
      db: emptyDb,
      bucket,
      clock,
      currentVersion: '0.95.0',
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes('api.github.com')) {
          return new Response('rate limited', { status: 403 });
        }
        if (url.endsWith('kinloom-release-manifest-v0.95.1.json')) {
          const badRes = new Response(
            JSON.stringify({
              worker_bundle: { filename: 'kinloom-worker-v0.95.1.mjs', sha256: workerSha },
            }),
            { status: 200 }
          );
          Object.defineProperty(badRes, 'url', { value: 'https://evil.example.com/manifest.json' });
          return badRes;
        }
        return new Response(null, {
          status: 302,
          headers: { location: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.95.1' },
        });
      },
    });
    const untrustedRel = await untrustedManifestAdapter.fetchLatestRelease('stable');
    expect(untrustedRel?.sha256).toBeNull();

    // Redirect pointing to the already-installed version returns null
    const sameVersionFallback = new D1SiteUpdateAdapter({
      db: emptyDb,
      bucket,
      clock,
      currentVersion: '0.95.1',
      fetchImpl: async (input) => {
        if (String(input).includes('api.github.com')) {
          return new Response('rate limited', { status: 403 });
        }
        return new Response(null, {
          status: 302,
          headers: { location: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.95.1' },
        });
      },
    });
    expect(await sameVersionFallback.fetchLatestRelease('stable')).toBeNull();

    // Missing tag_name
    nextPayload = new Response(JSON.stringify({}), { status: 200 });
    expect(await adapter.fetchLatestRelease('stable')).toBeNull();

    // Same version => none
    nextPayload = new Response(
      JSON.stringify({ tag_name: 'v0.91.0', published_at: '2026-11-29T11:00:00Z' }),
      { status: 200 }
    );
    expect(await adapter.fetchLatestRelease('stable')).toBeNull();

    // Major version without name or provenance asset
    nextPayload = new Response(JSON.stringify({ tag_name: 'v1.0.0', published_at: '2026-11-29T11:00:00Z' }), {
      status: 200,
    });
    const majorRel = await adapter.fetchLatestRelease('stable');
    expect(majorRel?.bump_kind).toBe('major');
    expect(majorRel?.breaking_notes).toContain('major release notes');

    const preflightNoProv = await adapter.runPreflightChecks(majorRel);
    expect(preflightNoProv.some((c) => c.id === 'database_health' && c.status === 'warn')).toBe(true);
    expect(preflightNoProv.some((c) => c.id === 'release_signature')).toBe(true);

    expect((await adapter.getPolicy()).mode).toBe('patch_only');
    expect(await adapter.listCheckpoints()).toEqual([]);
    expect(await adapter.listRuns()).toEqual([]);
    expect((await adapter.applyRelease({ release: {} as never, checkpoint: null })).ok).toBe(false);
    expect(
      (await adapter.rollbackToCheckpoint({ checkpoint: {} as never, restoreDataSnapshot: false })).ok
    ).toBe(false);
    expect((await adapter.verifyPostUpdateHealth('0.91.0')).ok).toBe(true);

    // Non-missing-table DB errors are rethrown rather than swallowed
    const brokenDb = {
      prepare: () => ({
        first: async () => {
          throw 'disk_io_error';
        },
        all: async () => {
          throw new Error('disk_io_error');
        },
      }),
    } as unknown as D1Database;
    const brokenAdapter = new D1SiteUpdateAdapter({
      db: brokenDb,
      bucket,
      clock,
      currentVersion: '0.91.0',
    });
    await expect(brokenAdapter.getPolicy()).rejects.toBe('disk_io_error');
    await expect(brokenAdapter.listCheckpoints()).rejects.toThrow(/disk_io_error/);
    await expect(brokenAdapter.listRuns()).rejects.toThrow(/disk_io_error/);
  });
});
