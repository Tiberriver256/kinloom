/** @vitest-environment jsdom */
import type { AdminSiteUpdatesResponse, SiteUpdateMutationResponse } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { SiteUpdatesSection } from './SiteUpdatesSection.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: Array<() => void> = [];

function mountEl(el: React.ReactElement): HTMLDivElement {
  const c = document.createElement('div');
  document.body.append(c);
  const root = createRoot(c);
  act(() => {
    root.render(el);
  });
  cleanups.push(() => {
    act(() => {
      root.unmount();
    });
    c.remove();
  });
  return c;
}

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

const SAMPLE_UPDATES: AdminSiteUpdatesResponse = {
  current_version: '0.91.0',
  deployment_mode: 'live_server',
  supports_live_apply: true,
  github_writeback_required: false,
  release_feed_origin: 'https://api.github.com',
  last_checked_at: '2026-11-29T12:00:00Z',
  available_release: {
    version: '0.91.1',
    tag: 'v0.91.1',
    published_at: '2026-11-29T11:00:00Z',
    bump_kind: 'patch',
    summary: 'Maintenance release with faster search.',
    highlights: ['Faster live person search', 'Verified SLSA provenance'],
    sha256: 'a1ba67a130459e662b49538193e8c2e2cdf4f19ec11af902db8fd658a4b1eed0',
    provenance_url:
      'https://github.com/Tiberriver256/kinloom/releases/download/v0.91.1/kinloom-v0.91.1.intoto.jsonl',
    release_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.91.1',
    requires_migrations: [],
    breaking_notes: null,
  },
  policy: {
    mode: 'patch_only',
    channel: 'stable',
    auto_backup_before_update: true,
    auto_rollback_on_health_failure: true,
    maintenance_window_utc: '03:00-05:00',
    updated_at: null,
    updated_by: null,
  },
  preflight_checks: [
    {
      id: 'db',
      label: 'Archive database & storage',
      status: 'pass',
      detail: 'Healthy at 0009_site_updates.sql.',
    },
    { id: 'backup', label: 'R2 pre-update checkpoint storage', status: 'warn', detail: 'Low disk warning.' },
  ],
  checkpoints: [
    {
      checkpoint_id: 'chk_0001',
      created_at: '2026-11-28T10:00:00Z',
      created_by: 'admin@example.com',
      from_version: '0.90.0',
      target_version: '0.91.0',
      head_revision_id: 41,
      entity_count: 54,
      schema_migration_level: '0009_site_updates.sql',
      backup_ref: 'r2://backups/chk_0001.json',
      d1_bookmark: 'd1-bm-r41',
      note: null,
    },
  ],
  recent_runs: [],
  pending_migrations: [],
};

describe('SiteUpdatesSection behavioral UX flows', () => {
  it('supports checking updates, switching all policy options, applying an update, and two-step rollback with cancel & data restore', async () => {
    let checkCalls = 0;
    let savedPolicyMode: string | null = null;
    let appliedVersion: string | null = null;
    let rolledBackRestoreData: boolean | null = null;

    const mutationResult: SiteUpdateMutationResponse = {
      run: {
        run_id: 'upd_001',
        kind: 'apply',
        status: 'succeeded',
        from_version: '0.91.0',
        to_version: '0.91.1',
        triggered_by: 'admin@example.com',
        trigger_source: 'admin_panel',
        started_at: '2026-11-29T12:00:00Z',
        completed_at: '2026-11-29T12:00:01Z',
        checkpoint_id: 'chk_0002',
        error_message: null,
        steps: [
          { step: 'preflight', status: 'pass', detail: 'All checks passed.', duration_ms: 10 },
          { step: 'migrate', status: 'skipped', detail: 'No migrations required.', duration_ms: 0 },
          { step: 'apply', status: 'pass', detail: 'Switched cleanly to v0.91.1.', duration_ms: 50 },
        ],
      },
      status: { ...SAMPLE_UPDATES, current_version: '0.91.1', available_release: null },
    };

    const c = mountEl(
      <SiteUpdatesSection
        updates={SAMPLE_UPDATES}
        loading={false}
        error={null}
        supported
        onCheckUpdates={async () => {
          checkCalls += 1;
        }}
        onUpdatePolicy={async (input) => {
          savedPolicyMode = input.mode;
        }}
        onApplyUpdate={async (input) => {
          appliedVersion = input.target_version;
          return mutationResult;
        }}
        onRollbackUpdate={async (input) => {
          rolledBackRestoreData = input.restore_data_snapshot;
          return {
            ...mutationResult,
            run: { ...mutationResult.run, kind: 'rollback', to_version: '0.90.0' },
          };
        }}
      />
    );

    expect(c.textContent).toContain('No GitHub write-back required');
    expect(c.textContent).toContain('Update Available: v0.91.1');
    expect(c.textContent).toContain('WARN');
    expect(c.textContent).toContain(
      'Use off-site backups, D1 SQL exports, or Cloudflare D1 Time Travel for full archive data backups.'
    );
    expect(c.textContent).not.toContain('Use Export or D1 Time Travel');

    // Check for Updates
    const checkBtn = Array.from(c.querySelectorAll('button')).find(
      (b) => b.textContent === 'Check for Updates'
    )!;
    await act(async () => {
      checkBtn.click();
      await Promise.resolve();
    });
    expect(checkCalls).toBe(1);

    // Cycle through radio options & checkboxes
    const minorRadio = c.querySelector<HTMLInputElement>('input[type="radio"][value="minor_and_patch"]')!;
    const manualRadio = c.querySelector<HTMLInputElement>('input[type="radio"][value="manual"]')!;
    const patchRadio = c.querySelector<HTMLInputElement>('input[type="radio"][value="patch_only"]')!;
    act(() => {
      minorRadio.click();
      patchRadio.click();
      manualRadio.click();
    });
    const checkboxes = Array.from(c.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
    act(() => {
      for (const box of checkboxes) {
        box.click();
      }
    });

    const savePolicyBtn = Array.from(c.querySelectorAll('button')).find(
      (b) => b.textContent === 'Save Update Policy'
    )!;
    await act(async () => {
      savePolicyBtn.click();
      await Promise.resolve();
    });
    expect(savedPolicyMode).toBe('manual');
    expect(c.textContent).toContain('Update preferences saved.');

    // Click Update to v0.91.1
    const applyBtn = Array.from(c.querySelectorAll('button')).find(
      (b) => b.textContent === 'Update to v0.91.1'
    )!;
    await act(async () => {
      applyBtn.click();
      await Promise.resolve();
    });
    expect(appliedVersion).toBe('0.91.1');
    expect(c.textContent).toContain('Updated Kinloom from v0.91.0 to v0.91.1');

    // Open rollback confirm, click Cancel, re-open, toggle data snapshot, confirm
    const restoreBtn = Array.from(c.querySelectorAll('button')).find(
      (b) => b.textContent === 'Restore v0.90.0'
    )!;
    act(() => {
      restoreBtn.click();
    });
    const cancelBtn = Array.from(c.querySelectorAll('button')).find((b) => b.textContent === 'Cancel')!;
    act(() => {
      cancelBtn.click();
    });
    expect(c.textContent).not.toContain('Restore Kinloom to v0.90.0?');

    const restoreBtnAgain = Array.from(c.querySelectorAll('button')).find(
      (b) => b.textContent === 'Restore v0.90.0'
    )!;
    act(() => {
      restoreBtnAgain.click();
    });
    expect(c.textContent).not.toContain('Also restore family archive data');
    expect(c.textContent).toContain(
      'use off-site backups, D1 SQL exports, or Cloudflare D1 Time Travel to restore archive data.'
    );
    expect(c.textContent).not.toContain('use Export or D1 Time Travel');
    const confirmBtn = Array.from(c.querySelectorAll('button')).find(
      (b) => b.textContent === 'Restore v0.90.0'
    )!;
    await act(async () => {
      confirmBtn.click();
      await Promise.resolve();
    });
    expect(rolledBackRestoreData).toBe(false);
  });

  it('handles loading, unsupported, up-to-date, major confirmation, minor badge, failed preflight, run failure/rollback banners, and action errors', async () => {
    const noop = async () => {};
    const rejectFn = async () => {
      throw new Error('Network unreachable');
    };
    const rejectStringFn = async () => {
      throw 'Plain string failure';
    };

    // Unsupported renders empty
    const unsupportedEl = mountEl(
      <SiteUpdatesSection
        updates={null}
        loading={false}
        error={null}
        supported={false}
        onCheckUpdates={noop}
        onUpdatePolicy={noop}
        onApplyUpdate={rejectFn}
        onRollbackUpdate={rejectFn}
      />
    );
    expect(unsupportedEl.textContent).toBe('');

    // Loading state
    const loadingEl = mountEl(
      <SiteUpdatesSection
        updates={null}
        loading
        error="Initial load warning"
        supported
        onCheckUpdates={noop}
        onUpdatePolicy={noop}
        onApplyUpdate={rejectFn}
        onRollbackUpdate={rejectFn}
      />
    );
    expect(loadingEl.textContent).toContain('Loading update status');
    expect(loadingEl.textContent).toContain('Initial load warning');

    // Up-to-date state + failed apply run + non-Error string rejection
    const upToDateEl = mountEl(
      <SiteUpdatesSection
        updates={{
          ...SAMPLE_UPDATES,
          available_release: null,
          recent_runs: [
            {
              run_id: 'upd_stopped',
              kind: 'apply',
              status: 'failed',
              from_version: '0.91.0',
              to_version: '0.91.1',
              triggered_by: 'admin@example.com',
              trigger_source: 'admin_panel',
              started_at: '2026-11-29T12:00:00Z',
              completed_at: '2026-11-29T12:00:01Z',
              checkpoint_id: null,
              error_message: 'Migration halted cleanly',
              steps: [{ step: 'migrate', status: 'fail', detail: 'Dry-run mismatch', duration_ms: 15 }],
            },
          ],
        }}
        loading={false}
        error={null}
        supported
        onCheckUpdates={rejectStringFn}
        onUpdatePolicy={rejectStringFn}
        onApplyUpdate={rejectStringFn}
        onRollbackUpdate={rejectStringFn}
      />
    );
    expect(upToDateEl.textContent).toContain('Kinloom Is Up to Date');
    expect(upToDateEl.textContent).toContain('Select Check for Updates anytime');
    expect(upToDateEl.textContent).not.toContain('Click Check for Updates');
    expect(upToDateEl.textContent).toContain('Update to v0.91.1 stopped safely');
    await act(async () => {
      Array.from(upToDateEl.querySelectorAll('button'))
        .find((b) => b.textContent === 'Check for Updates')!
        .click();
      await Promise.resolve();
    });
    expect(upToDateEl.textContent).toContain('Plain string failure');

    // Major release checkbox unlocks Apply button; errors from callbacks display alert banner
    const majorEl = mountEl(
      <SiteUpdatesSection
        updates={{
          ...SAMPLE_UPDATES,
          available_release: {
            ...SAMPLE_UPDATES.available_release!,
            version: '1.0.0',
            bump_kind: 'major',
            breaking_notes: 'Review plugin API changes',
          },
          recent_runs: [
            {
              run_id: 'upd_rb',
              kind: 'apply',
              status: 'rolled_back',
              from_version: '0.91.0',
              to_version: '0.91.0',
              triggered_by: 'admin@example.com',
              trigger_source: 'admin_panel',
              started_at: '2026-11-29T12:00:00Z',
              completed_at: '2026-11-29T12:00:01Z',
              checkpoint_id: 'chk_0001',
              error_message: 'Health probe failed',
              steps: [
                { step: 'health_check', status: 'fail', detail: '500 on /api/health', duration_ms: 12 },
              ],
            },
          ],
        }}
        loading={false}
        error={null}
        supported
        onCheckUpdates={rejectFn}
        onUpdatePolicy={rejectFn}
        onApplyUpdate={rejectFn}
        onRollbackUpdate={rejectFn}
      />
    );
    expect(majorEl.textContent).toContain('Automatic rollback protected your site');
    const applyMajorBtn = Array.from(majorEl.querySelectorAll('button')).find(
      (b) => b.textContent === 'Update to v1.0.0'
    )!;
    expect(applyMajorBtn.disabled).toBe(true);
    const majorCheck = Array.from(majorEl.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))[1]!;
    act(() => {
      majorCheck.click();
    });
    expect(applyMajorBtn.disabled).toBe(false);

    // Trigger error handling in check, policy, apply, rollback
    await act(async () => {
      Array.from(majorEl.querySelectorAll('button'))
        .find((b) => b.textContent === 'Check for Updates')!
        .click();
      await Promise.resolve();
    });
    expect(majorEl.textContent).toContain('Network unreachable');

    await act(async () => {
      Array.from(majorEl.querySelectorAll('button'))
        .find((b) => b.textContent === 'Save Update Policy')!
        .click();
      await Promise.resolve();
    });
    await act(async () => {
      applyMajorBtn.click();
      await Promise.resolve();
    });
    act(() => {
      Array.from(majorEl.querySelectorAll('button'))
        .find((b) => b.textContent === 'Restore v0.90.0')!
        .click();
    });
    await act(async () => {
      Array.from(majorEl.querySelectorAll('button'))
        .find((b) => b.textContent === 'Restore v0.90.0')!
        .click();
      await Promise.resolve();
    });

    // Static + minor + failed preflight + empty checkpoints
    const staticEl = mountEl(
      <SiteUpdatesSection
        updates={{
          ...SAMPLE_UPDATES,
          deployment_mode: 'static_github_pages',
          supports_live_apply: false,
          available_release: {
            ...SAMPLE_UPDATES.available_release!,
            version: '0.92.0',
            bump_kind: 'minor',
          },
          preflight_checks: [{ id: 'disk', label: 'Disk space', status: 'fail', detail: 'Disk full' }],
          checkpoints: [],
          recent_runs: [
            {
              run_id: 'upd_fail_rb',
              kind: 'rollback',
              status: 'failed',
              from_version: '0.91.1',
              to_version: '0.91.0',
              triggered_by: 'admin@example.com',
              trigger_source: 'admin_panel',
              started_at: '2026-11-29T12:00:00Z',
              completed_at: '2026-11-29T12:00:01Z',
              checkpoint_id: 'chk_0001',
              error_message: 'Restore failed',
              steps: [],
            },
          ],
        }}
        loading={false}
        error={null}
        supported
        onCheckUpdates={noop}
        onUpdatePolicy={noop}
        onApplyUpdate={rejectFn}
        onRollbackUpdate={rejectFn}
      />
    );
    expect(staticEl.textContent).toContain('Automated GitHub Pull Requests');
    expect(staticEl.textContent).toContain('Minor — New features');
    expect(staticEl.textContent).toContain('FAIL');
    expect(staticEl.textContent).toContain('No update checkpoints yet');
    expect(staticEl.textContent).toContain('Rollback to v0.91.0 failed');
  });

  it('distinguishes live_server vs static_github_pages guidance when supports_live_apply is false', () => {
    const noop = async () => {};
    const rejectFn = async () => {
      throw new Error('Should not be called');
    };

    const liveNoHookEl = mountEl(
      <SiteUpdatesSection
        updates={{
          ...SAMPLE_UPDATES,
          deployment_mode: 'live_server',
          supports_live_apply: false,
        }}
        loading={false}
        error={null}
        supported
        onCheckUpdates={noop}
        onUpdatePolicy={noop}
        onApplyUpdate={rejectFn}
        onRollbackUpdate={rejectFn}
      />
    );

    expect(liveNoHookEl.textContent).toContain('Live Server Mode');
    expect(liveNoHookEl.textContent).toContain('live Cloudflare Worker');
    expect(liveNoHookEl.textContent).toContain('deploy hook or self-update adapter');
    expect(liveNoHookEl.textContent).toContain('@kinloom/*');
    expect(liveNoHookEl.textContent).toContain('npx kinloom migrate --remote');
    expect(liveNoHookEl.textContent).toContain('npx wrangler deploy');
    expect(liveNoHookEl.textContent).toContain('v0.91.1');
    expect(liveNoHookEl.textContent).not.toContain('Automated GitHub Pull Requests');
    expect(liveNoHookEl.textContent).not.toContain('this static site');
    expect(liveNoHookEl.textContent).not.toContain('Merge the open Kinloom update PR');
    expect(
      Array.from(liveNoHookEl.querySelectorAll('button')).find((b) => b.textContent === 'Update to v0.91.1')
    ).toBeUndefined();

    const staticPagesEl = mountEl(
      <SiteUpdatesSection
        updates={{
          ...SAMPLE_UPDATES,
          deployment_mode: 'static_github_pages',
          supports_live_apply: false,
        }}
        loading={false}
        error={null}
        supported
        onCheckUpdates={noop}
        onUpdatePolicy={noop}
        onApplyUpdate={rejectFn}
        onRollbackUpdate={rejectFn}
      />
    );

    expect(staticPagesEl.textContent).toContain('Static GitHub Pages (Auto-PR)');
    expect(staticPagesEl.textContent).toContain('Automated GitHub Pull Requests update this static site');
    expect(staticPagesEl.textContent).toContain(
      'Merge the open Kinloom update PR in GitHub to upgrade to v0.91.1.'
    );
    expect(staticPagesEl.textContent).not.toContain('live Cloudflare Worker');
    expect(staticPagesEl.textContent).not.toContain('npx wrangler deploy');
    expect(
      Array.from(staticPagesEl.querySelectorAll('button')).find((b) => b.textContent === 'Update to v0.91.1')
    ).toBeUndefined();
  });

  it('uses checkboxes (not immediate switches) inside Automatic Update Policy card, shows Unsaved changes badge, and copies SHA-256 & checkpoint IDs', async () => {
    const copiedValues: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copiedValues.push(text);
        },
      },
    });
    const noop = async () => {};
    const rejectFn = async (): Promise<SiteUpdateMutationResponse> => {
      throw new Error('unused');
    };
    const el = mountEl(
      <SiteUpdatesSection
        updates={SAMPLE_UPDATES}
        loading={false}
        error={null}
        supported
        onCheckUpdates={noop}
        onUpdatePolicy={noop}
        onApplyUpdate={rejectFn}
        onRollbackUpdate={rejectFn}
      />
    );

    const policyCard = el.querySelector('[data-testid="site-updates-policy-card"]');
    expect(policyCard).not.toBeNull();
    // Inside a Save-gated card, boolean options use checkboxes rather than immediate-effect switches
    expect(policyCard?.querySelectorAll('input[role="switch"]').length).toBe(0);
    expect(policyCard?.querySelectorAll('input[type="checkbox"]').length).toBe(2);
    expect(el.textContent).not.toContain('Unsaved changes');

    const firstCheckbox = policyCard?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    act(() => {
      firstCheckbox?.click();
    });
    expect(el.textContent).toContain('Unsaved changes');

    const copyShaBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Copy SHA-256')
    );
    const copyIdBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Copy ID')
    );
    expect(copyShaBtn).toBeDefined();
    expect(copyIdBtn).toBeDefined();
    expect(copyShaBtn?.getAttribute('aria-label')).toBe('Copy SHA-256 — release SHA-256 digest');
    expect(copyIdBtn?.getAttribute('aria-label')).toBe('Copy ID — checkpoint chk_0001');

    await act(async () => {
      copyShaBtn?.click();
      await Promise.resolve();
    });
    expect(copyShaBtn?.textContent).toBe('Copied');
    expect(copyShaBtn?.getAttribute('aria-label')).toBe('Copied — release SHA-256 digest');

    await act(async () => {
      copyIdBtn?.click();
      await Promise.resolve();
    });
    expect(copyIdBtn?.textContent).toBe('Copied');
    expect(copyIdBtn?.getAttribute('aria-label')).toBe('Copied — checkpoint chk_0001');
    expect(copiedValues).toEqual([SAMPLE_UPDATES.available_release?.sha256, 'chk_0001']);
  });
});
