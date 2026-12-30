import type { Clock, SiteUpdateReleaseInfo } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createAdminRouteHandler } from '../http/routes/adminRoutes.js';
import type { AdminService } from './adminService.js';
import { InMemorySiteUpdateAdapter, type SiteUpdatePort, SiteUpdateService } from './siteUpdateService.js';

const fixedClock = (iso: string): Clock => ({
  now: () => new Date(iso),
  nowIso: () => iso,
  currentYear: () => new Date(iso).getUTCFullYear(),
});

const PATCH_RELEASE: SiteUpdateReleaseInfo = {
  version: '0.91.1',
  tag: 'v0.91.1',
  published_at: '2026-11-29T10:00:00Z',
  bump_kind: 'patch',
  summary: 'Security and performance patch.',
  highlights: ['Faster bundle cache'],
  sha256: 'a1ba67a130459e662b49538193e8c2e2cdf4f19ec11af902db8fd658a4b1eed0',
  provenance_url:
    'https://github.com/Tiberriver256/kinloom/releases/download/v0.91.1/kinloom-v0.91.1.intoto.jsonl',
  release_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.91.1',
  requires_migrations: ['0009_site_updates.sql'],
  breaking_notes: null,
};

const MINOR_NO_MIG_RELEASE: SiteUpdateReleaseInfo = {
  ...PATCH_RELEASE,
  version: '0.92.0',
  tag: 'v0.92.0',
  bump_kind: 'minor',
  sha256: null,
  requires_migrations: [],
};

const MAJOR_RELEASE: SiteUpdateReleaseInfo = {
  ...PATCH_RELEASE,
  version: '1.0.0',
  tag: 'v1.0.0',
  bump_kind: 'major',
  breaking_notes: 'Drops legacy v0 plugin shims.',
};

describe('SiteUpdateService — safe updates, automatic backup, health-probe auto-rollback, and manual rollback', () => {
  it('checks updates, saves policy, creates pre-update backup checkpoint, applies update, and rolls back cleanly', async () => {
    const clock = fixedClock('2026-11-29T12:00:00Z');
    const adapter = new InMemorySiteUpdateAdapter({
      currentVersion: '0.91.0',
      availableRelease: PATCH_RELEASE,
      headRevisionId: () => 42,
      entityCount: () => 128,
    });
    const service = new SiteUpdateService(adapter, clock);

    const checked = await service.checkForUpdates();
    expect(checked.github_writeback_required).toBe(false);
    expect(checked.available_release?.version).toBe('0.91.1');
    expect(checked.preflight_checks.every((c) => c.status === 'pass')).toBe(true);
    expect(checked.preflight_checks.find((c) => c.id === 'backup_ready')?.label).toBe(
      'R2 pre-update checkpoint storage'
    );

    const policyUpdated = await service.updatePolicy(
      {
        mode: 'minor_and_patch',
        channel: 'stable',
        auto_backup_before_update: true,
        auto_rollback_on_health_failure: true,
      },
      'admin@example.com'
    );
    expect(policyUpdated.policy.mode).toBe('minor_and_patch');
    expect(policyUpdated.policy.updated_by).toBe('admin@example.com');

    const applied = await service.applyUpdate(
      { target_version: '0.91.1', create_backup: true, confirm_major_upgrade: false },
      'admin@example.com'
    );
    expect(applied.run.status).toBe('succeeded');
    expect(applied.run.checkpoint_id).toBe('chk_0001');
    expect(applied.status.current_version).toBe('0.91.1');
    expect(applied.status.checkpoints).toHaveLength(1);
    expect(applied.status.checkpoints[0]?.head_revision_id).toBe(42);

    // One-click rollback with data snapshot restore
    const rolledBack = await service.rollback(
      { checkpoint_id: 'chk_0001', restore_data_snapshot: true },
      'admin@example.com'
    );
    expect(rolledBack.run.kind).toBe('rollback');
    expect(rolledBack.run.status).toBe('succeeded');
    expect(rolledBack.status.current_version).toBe('0.91.0');
    expect(rolledBack.run.steps[0]?.detail).toContain('archive snapshot r2://backups/checkpoint-1-r42.json');
  });

  it('automatically rolls back when post-update health probe fails, and handles apply/rollback failure states', async () => {
    const clock = fixedClock('2026-11-29T12:00:00Z');
    const adapter = new InMemorySiteUpdateAdapter({
      currentVersion: '0.91.0',
      availableRelease: PATCH_RELEASE,
      failNextHealthCheck: true,
    });
    const service = new SiteUpdateService(adapter, clock);

    const result = await service.applyUpdate(
      { target_version: '0.91.1', create_backup: true, confirm_major_upgrade: false },
      'admin@example.com'
    );
    expect(result.run.status).toBe('rolled_back');
    expect(result.status.current_version).toBe('0.91.0');
    expect(result.run.steps.some((s) => s.step === 'health_check' && s.status === 'fail')).toBe(true);
    expect(result.run.steps.some((s) => s.step === 'rollback' && s.status === 'pass')).toBe(true);

    // Disable auto-backup and auto-rollback, skip migrations, fail health check
    await service.updatePolicy(
      {
        mode: 'manual',
        channel: 'stable',
        auto_backup_before_update: false,
        auto_rollback_on_health_failure: false,
      },
      'admin@example.com'
    );
    adapter.setAvailableRelease(MINOR_NO_MIG_RELEASE);
    adapter.setFailNextHealthCheck(true);
    await service.checkForUpdates();

    const noAutoRb = await service.applyUpdate(
      { target_version: '0.92.0', create_backup: false, confirm_major_upgrade: false },
      'admin@example.com'
    );
    expect(noAutoRb.run.status).toBe('failed');
    expect(noAutoRb.run.steps.some((s) => s.step === 'backup' && s.status === 'skipped')).toBe(true);
    expect(noAutoRb.run.steps.some((s) => s.step === 'migrate' && s.status === 'skipped')).toBe(true);

    // Port returning applyRelease ok:false and rollback health_check ok:false
    const baseAdapter = new InMemorySiteUpdateAdapter({
      currentVersion: '0.91.0',
      availableRelease: PATCH_RELEASE,
    });
    const failingApplyPort: SiteUpdatePort = {
      deploymentMode: 'live_server',
      supportsLiveApply: true,
      releaseFeedOrigin: 'https://api.github.com',
      getCurrentVersion: () => baseAdapter.getCurrentVersion(),
      fetchLatestRelease: (ch) => baseAdapter.fetchLatestRelease(ch),
      getPolicy: () => baseAdapter.getPolicy(),
      savePolicy: (p) => baseAdapter.savePolicy(p),
      runPreflightChecks: (r) => baseAdapter.runPreflightChecks(r),
      createCheckpoint: (p) => baseAdapter.createCheckpoint(p),
      listCheckpoints: () => baseAdapter.listCheckpoints(),
      listRuns: () => baseAdapter.listRuns(),
      recordRun: (r) => baseAdapter.recordRun(r),
      applyRelease: async () => ({ ok: false, detail: 'Deploy API returned 502.' }),
      verifyPostUpdateHealth: async () => ({ ok: false, detail: 'Post-rollback health failed.' }),
      rollbackToCheckpoint: async () => ({ ok: true, detail: 'Rolled back.' }),
    };
    const failingService = new SiteUpdateService(failingApplyPort, clock);
    const failedApply = await failingService.applyUpdate(
      { target_version: '0.91.1', create_backup: true, confirm_major_upgrade: false },
      'admin@example.com'
    );
    expect(failedApply.run.status).toBe('failed');
    expect(failedApply.run.error_message).toContain('502');

    const failedRbHealth = await failingService.rollback(
      { checkpoint_id: failedApply.run.checkpoint_id!, restore_data_snapshot: false },
      'admin@example.com'
    );
    expect(failedRbHealth.run.status).toBe('failed');
    expect(failedRbHealth.run.error_message).toContain('Post-rollback health failed');
  });

  it('blocks major upgrades without explicit confirmation, stops safely on failed migration, and validates error paths', async () => {
    const clock = fixedClock('2026-11-29T12:00:00Z');
    const adapter = new InMemorySiteUpdateAdapter({
      currentVersion: '0.91.0',
      availableRelease: MAJOR_RELEASE,
      failNextMigration: true,
    });
    const service = new SiteUpdateService(adapter, clock);

    // Target mismatch throws 409
    await expect(
      service.applyUpdate(
        { target_version: '0.99.9', create_backup: true, confirm_major_upgrade: false },
        'admin@example.com'
      )
    ).rejects.toThrow(/is not currently available/);

    // Missing checkpoint on rollback throws 404
    await expect(
      service.rollback({ checkpoint_id: 'chk_missing', restore_data_snapshot: false }, 'admin@example.com')
    ).rejects.toThrow(/was not found/);

    await expect(
      service.applyUpdate(
        { target_version: '1.0.0', create_backup: true, confirm_major_upgrade: false },
        'admin@example.com'
      )
    ).rejects.toThrow(/explicit admin confirmation/);

    // Even with confirmation, failed migration stops cleanly before swapping runtime
    const failedMig = await service.applyUpdate(
      { target_version: '1.0.0', create_backup: true, confirm_major_upgrade: true },
      'admin@example.com'
    );
    expect(failedMig.run.status).toBe('failed');
    expect(failedMig.status.current_version).toBe('0.91.0');
  });

  it('runs auto-update only for eligible policy releases and rejects live apply/rollback on static deployments', async () => {
    const clock = fixedClock('2026-11-29T12:00:00Z');
    const patchAdapter = new InMemorySiteUpdateAdapter({
      currentVersion: '0.91.0',
      availableRelease: PATCH_RELEASE,
    });
    const patchService = new SiteUpdateService(patchAdapter, clock);
    const autoResult = await patchService.runAutoUpdateIfEligible();
    expect(autoResult?.run.status).toBe('succeeded');
    expect(autoResult?.run.trigger_source).toBe('auto_policy');
    expect(autoResult?.status.current_version).toBe('0.91.1');

    // No newer release available => returns null
    patchAdapter.setAvailableRelease(null);
    expect(await patchService.runAutoUpdateIfEligible()).toBeNull();

    // Minor release under patch_only => ineligible => returns null
    patchAdapter.setAvailableRelease(MINOR_NO_MIG_RELEASE);
    expect(await patchService.runAutoUpdateIfEligible()).toBeNull();

    // Static deployment rejects live apply & rollback with 409
    const staticAdapter = new InMemorySiteUpdateAdapter({
      currentVersion: '0.91.0',
      deploymentMode: 'static_github_pages',
      supportsLiveApply: false,
      availableRelease: PATCH_RELEASE,
    });
    const staticService = new SiteUpdateService(staticAdapter, clock);
    expect(await staticService.runAutoUpdateIfEligible()).toBeNull();
    await expect(
      staticService.applyUpdate(
        { target_version: '0.91.1', create_backup: true, confirm_major_upgrade: false },
        'admin@example.com'
      )
    ).rejects.toThrow(/Live in-panel updates are not enabled/);
    await expect(
      staticService.rollback({ checkpoint_id: 'chk_0001', restore_data_snapshot: false }, 'admin@example.com')
    ).rejects.toThrow(/Live in-panel rollback is not enabled/);
  });

  it('serves all /api/admin/updates HTTP endpoints behind admin RBAC via adminRoutes', async () => {
    const clock = fixedClock('2026-11-29T12:00:00Z');
    const adapter = new InMemorySiteUpdateAdapter({
      currentVersion: '0.91.0',
      availableRelease: PATCH_RELEASE,
    });
    const service = new SiteUpdateService(adapter, clock);
    const handler = createAdminRouteHandler(
      {} as AdminService,
      undefined,
      undefined,
      undefined,
      undefined,
      service
    );

    const makeCtx = (method: string, path: string, body?: unknown, role: 'admin' | 'editor' = 'admin') => {
      const url = new URL(`https://archive.example.com${path}`);
      const headers: Record<string, string> = { origin: 'https://archive.example.com' };
      const init: RequestInit = { method, headers };
      if (body !== undefined) {
        headers['content-type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      const request = new Request(url.toString(), init);
      return {
        request,
        url,
        pathname: url.pathname,
        isSecure: true,
        method,
        segments: url.pathname.split('/').filter(Boolean),
        auth: {
          principal: {
            kind: 'user' as const,
            email: 'admin@example.com',
            display_name: 'Admin',
            role,
          },
          authMethod: 'cookie' as const,
          bearerRejected: false,
          inviteToken: null,
        },
        telemetry: { queueSecurityEvent: () => {}, recordSpan: () => {} } as never,
      };
    };

    // Non-admin is blocked
    await expect(handler(makeCtx('GET', '/api/admin/updates', undefined, 'editor'))).rejects.toThrow();

    // GET /api/admin/updates
    const getRes = await handler(makeCtx('GET', '/api/admin/updates'));
    expect(getRes?.status).toBe(200);

    // POST /api/admin/updates/check
    const checkRes = await handler(makeCtx('POST', '/api/admin/updates/check'));
    expect(checkRes?.status).toBe(200);

    // PUT /api/admin/updates/policy
    const policyRes = await handler(
      makeCtx('PUT', '/api/admin/updates/policy', {
        mode: 'manual',
        channel: 'stable',
        auto_backup_before_update: true,
        auto_rollback_on_health_failure: true,
      })
    );
    expect(policyRes?.status).toBe(200);

    // POST /api/admin/updates/apply
    const applyRes = await handler(
      makeCtx('POST', '/api/admin/updates/apply', {
        target_version: '0.91.1',
        create_backup: true,
        confirm_major_upgrade: false,
      })
    );
    expect(applyRes?.status).toBe(200);
    const applyBody = (await applyRes?.json()) as { run: { checkpoint_id: string } };

    // POST /api/admin/updates/rollback
    const rbRes = await handler(
      makeCtx('POST', '/api/admin/updates/rollback', {
        checkpoint_id: applyBody.run.checkpoint_id,
        restore_data_snapshot: false,
      })
    );
    expect(rbRes?.status).toBe(200);
  });

  it('fetches createCheckpoint metadata concurrently without serial round-trips', async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    const delayed = async <T>(value: T): Promise<T> => {
      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return value;
    };
    const adapter = new InMemorySiteUpdateAdapter({
      currentVersion: '1.0.0',
      headRevisionId: () => delayed(99),
      entityCount: () => delayed(512),
      schemaMigrationLevel: () => delayed('0012_latest.sql'),
    });

    const ckpt = await adapter.createCheckpoint({
      fromVersion: '1.0.0',
      targetVersion: '1.1.0',
      createdBy: 'admin@example.com',
    });

    expect(peakInFlight).toBe(3);
    expect(ckpt.head_revision_id).toBe(99);
    expect(ckpt.entity_count).toBe(512);
    expect(ckpt.schema_migration_level).toBe('0012_latest.sql');
  });
});
