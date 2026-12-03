import type {
  AdminSiteUpdatesResponse,
  ApplySiteUpdateRequest,
  AutoUpdateMode,
  RollbackSiteUpdateRequest,
  SiteUpdateMutationResponse,
  SiteUpdateRunRecord,
  UpdateSiteUpdatePolicyRequest,
} from '@kinloom/core';
import type React from 'react';
import { Fragment, useEffect, useRef, useState } from 'react';
import { copyToClipboard } from '../../components/shareHelpers.js';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { cx } from '../../lib/cx.js';
import layoutStyles from '../../styles/Layout.module.css';
import { formatTabularIsoDate, middleTruncateIdentifier } from './adminHelpers.js';
import styles from './SiteUpdatesSection.module.css';

export interface SiteUpdatesSectionProps {
  readonly updates: AdminSiteUpdatesResponse | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly supported: boolean;
  readonly onCheckUpdates: () => Promise<void>;
  readonly onUpdatePolicy: (input: UpdateSiteUpdatePolicyRequest) => Promise<void>;
  readonly onApplyUpdate: (input: ApplySiteUpdateRequest) => Promise<SiteUpdateMutationResponse>;
  readonly onRollbackUpdate: (input: RollbackSiteUpdateRequest) => Promise<SiteUpdateMutationResponse>;
}

function formatBumpBadge(bumpKind: string): { label: string; tone: 'is-pass' | 'is-warn' | 'is-fail' } {
  if (bumpKind === 'major') {
    return { label: 'Major — Review before updating', tone: 'is-warn' };
  }
  if (bumpKind === 'minor') {
    return { label: 'Minor — New features', tone: 'is-pass' };
  }
  return { label: 'Patch — Bug fixes & security', tone: 'is-pass' };
}

export const SiteUpdatesSection: React.FC<SiteUpdatesSectionProps> = ({
  updates,
  loading,
  error,
  supported,
  onCheckUpdates,
  onUpdatePolicy,
  onApplyUpdate,
  onRollbackUpdate,
}) => {
  const [busyAction, setBusyAction] = useState<'check' | 'policy' | 'apply' | 'rollback' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [policySavedNotice, setPolicySavedNotice] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<SiteUpdateRunRecord | null>(null);
  const [copiedIdKey, setCopiedIdKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const [createBackup, setCreateBackup] = useState(true);
  const [confirmMajor, setConfirmMajor] = useState(false);

  const [policyMode, setPolicyMode] = useState<AutoUpdateMode>(updates?.policy.mode ?? 'patch_only');
  const [autoBackup, setAutoBackup] = useState<boolean>(updates?.policy.auto_backup_before_update ?? true);
  const [autoRollback, setAutoRollback] = useState<boolean>(
    updates?.policy.auto_rollback_on_health_failure ?? true
  );

  const [pendingRollbackId, setPendingRollbackId] = useState<string | null>(null);
  const [restoreDataSnapshot, setRestoreDataSnapshot] = useState(false);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!updates) return;
    setPolicyMode(updates.policy.mode);
    setAutoBackup(updates.policy.auto_backup_before_update);
    setAutoRollback(updates.policy.auto_rollback_on_health_failure);
  }, [
    updates?.policy.mode,
    updates?.policy.auto_backup_before_update,
    updates?.policy.auto_rollback_on_health_failure,
    updates,
  ]);

  if (!supported) {
    return null;
  }

  const handleCopyIdentifier = (key: string, value: string): void => {
    void copyToClipboard(value).then((ok) => {
      if (!ok) {
        return;
      }
      setCopiedIdKey(key);
      if (typeof window !== 'undefined') {
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          setCopiedIdKey((curr) => (curr === key ? null : curr));
        }, 2000);
      }
    });
  };

  const release = updates?.available_release ?? null;
  const releaseSha = release?.sha256 ?? null;
  const hasPreflightFailure = Boolean(updates?.preflight_checks.some((c) => c.status === 'fail'));
  const isMajorRelease = release?.bump_kind === 'major';
  const canClickApply =
    Boolean(updates?.supports_live_apply) &&
    Boolean(release) &&
    !hasPreflightFailure &&
    (!isMajorRelease || confirmMajor) &&
    busyAction === null;

  const policyDirty = Boolean(
    updates &&
      (policyMode !== updates.policy.mode ||
        autoBackup !== updates.policy.auto_backup_before_update ||
        autoRollback !== updates.policy.auto_rollback_on_health_failure)
  );

  const handleCheck = async (): Promise<void> => {
    setBusyAction('check');
    setActionError(null);
    setPolicySavedNotice(null);
    try {
      await onCheckUpdates();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSavePolicy = async (): Promise<void> => {
    setBusyAction('policy');
    setActionError(null);
    setPolicySavedNotice(null);
    try {
      await onUpdatePolicy({
        mode: policyMode,
        channel: updates?.policy.channel ?? 'stable',
        auto_backup_before_update: autoBackup,
        auto_rollback_on_health_failure: autoRollback,
        maintenance_window_utc: updates?.policy.maintenance_window_utc ?? '03:00-05:00',
      });
      setPolicySavedNotice('Update preferences saved.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleApply = async (): Promise<void> => {
    if (!release) return;
    setBusyAction('apply');
    setActionError(null);
    setPolicySavedNotice(null);
    try {
      const result = await onApplyUpdate({
        target_version: release.version,
        create_backup: createBackup,
        confirm_major_upgrade: confirmMajor,
      });
      setLastRun(result.run);
      setConfirmMajor(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmRollback = async (checkpointId: string): Promise<void> => {
    setBusyAction('rollback');
    setActionError(null);
    try {
      const result = await onRollbackUpdate({
        checkpoint_id: checkpointId,
        restore_data_snapshot: restoreDataSnapshot,
      });
      setLastRun(result.run);
      setPendingRollbackId(null);
      setRestoreDataSnapshot(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const displayRun = lastRun ?? updates?.recent_runs[0] ?? null;

  return (
    <section
      id="updates"
      className={`${cx(layoutStyles, 'place-map-box')} ${cx(styles, 'updates-section')}`}
      aria-labelledby="admin-updates-heading"
      data-testid="site-updates-section"
    >
      <div className={cx(styles, 'updates-header')}>
        <div className={cx(styles, 'updates-header-copy')}>
          <h2
            id="admin-updates-heading"
            className={`${cx(wikiPanelStyles, 'wiki-panel-title')} ${cx(styles, 'updates-title')}`}
          >
            Updates &amp; Rollback
          </h2>
          <p className={cx(styles, 'updates-subtitle')}>
            Upgrade Kinloom directly from this panel — no GitHub write tokens needed on the server. Kinloom
            backs up your family archive data automatically before any change.
          </p>
        </div>
        <div className={cx(styles, 'updates-actions')}>
          <button
            type="button"
            className={cx(styles, 'updates-btn-secondary')}
            onClick={() => {
              void handleCheck();
            }}
            disabled={loading || busyAction !== null}
          >
            {busyAction === 'check' ? 'Checking…' : 'Check for Updates'}
          </button>
        </div>
      </div>

      {updates && (
        <div className={cx(styles, 'updates-pill-row')}>
          <span className={cx(styles, 'updates-pill')} translate="no">
            Installed: v{updates.current_version}
          </span>
          <span className={cx(styles, 'updates-pill is-pass')}>✓ No GitHub write-back required</span>
          <span className={cx(styles, 'updates-pill')}>
            {updates.deployment_mode === 'live_server' ? 'Live Server Mode' : 'Static GitHub Pages (Auto-PR)'}
          </span>
          {updates.last_checked_at && (
            <span className={cx(styles, 'updates-pill')} translate="no">
              Checked: {formatTabularIsoDate(updates.last_checked_at, true)}
            </span>
          )}
        </div>
      )}

      {(error || actionError) && (
        <div className={cx(styles, 'updates-banner is-fail')} role="alert">
          {actionError ?? error}
        </div>
      )}

      {displayRun && (
        <div
          className={cx(
            styles,
            displayRun.status === 'succeeded'
              ? 'updates-banner is-pass'
              : displayRun.status === 'rolled_back'
                ? 'updates-banner is-warn'
                : 'updates-banner is-fail'
          )}
          role="status"
          data-testid="site-update-run-banner"
        >
          <strong>
            {displayRun.kind === 'rollback'
              ? displayRun.status === 'succeeded'
                ? `✓ Restored Kinloom to v${displayRun.to_version}`
                : `Rollback to v${displayRun.to_version} failed`
              : displayRun.status === 'succeeded'
                ? `✓ Updated Kinloom from v${displayRun.from_version} to v${displayRun.to_version}`
                : displayRun.status === 'rolled_back'
                  ? `Automatic rollback protected your site — restored v${displayRun.to_version}`
                  : `Update to v${displayRun.to_version} stopped safely`}
          </strong>
          {displayRun.error_message && <div>{displayRun.error_message}</div>}
          <ul className={cx(styles, 'updates-steps')}>
            {displayRun.steps.map((s) => (
              <li key={`${displayRun.run_id}-${s.step}`} className={cx(styles, 'updates-step-item')}>
                <span className={cx(styles, 'updates-step-name')} translate="no">
                  {s.status === 'pass' ? '✓' : s.status === 'fail' ? '✕' : '–'} {s.step}
                </span>
                <span className={cx(styles, 'updates-step-detail')}>{s.detail}</span>
                {typeof s.duration_ms === 'number' && (
                  <span className={cx(styles, 'updates-step-duration')} translate="no">
                    {`${s.duration_ms}\u00A0ms`}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {loading && !updates ? (
        <p className={cx(styles, 'updates-empty')}>Loading update status and preflight checks…</p>
      ) : updates ? (
        <div className={cx(styles, 'updates-grid')}>
          <div className={cx(styles, 'updates-card')}>
            <h3 className={cx(styles, 'updates-card-title')}>
              <span>
                {release ? (
                  <>
                    Update Available: <span translate="no">v{release.version}</span>
                  </>
                ) : (
                  'Kinloom Is Up to Date'
                )}
              </span>
              {release && (
                <span className={cx(styles, `updates-pill ${formatBumpBadge(release.bump_kind).tone}`)}>
                  {formatBumpBadge(release.bump_kind).label}
                </span>
              )}
            </h3>

            {release ? (
              <>
                <p className={cx(styles, 'updates-summary')}>{release.summary}</p>
                {release.highlights.length > 0 && (
                  <ul className={cx(styles, 'updates-list')}>
                    {release.highlights.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                )}
                <div className={cx(styles, 'updates-meta-links')}>
                  {release.release_url && (
                    <a href={release.release_url} target="_blank" rel="noreferrer">
                      Release notes
                    </a>
                  )}
                  {release.provenance_url && (
                    <a href={release.provenance_url} target="_blank" rel="noreferrer">
                      SLSA provenance
                    </a>
                  )}
                  {releaseSha && (
                    <span className={cx(styles, 'updates-id-group')}>
                      <span className={cx(styles, 'updates-sha')} translate="no" title={releaseSha}>
                        SHA-256: {middleTruncateIdentifier(releaseSha, 12, 8)}
                      </span>
                      <button
                        type="button"
                        className={cx(styles, 'updates-copy-chip')}
                        aria-label="Copy release SHA-256 digest"
                        title={releaseSha}
                        onClick={() => {
                          handleCopyIdentifier('release-sha', releaseSha);
                        }}
                      >
                        {copiedIdKey === 'release-sha' ? 'Copied' : 'Copy SHA-256'}
                      </button>
                    </span>
                  )}
                </div>
              </>
            ) : (
              <p className={cx(styles, 'updates-summary')}>
                You are running the latest verified release (
                <span translate="no">v{updates.current_version}</span>). Click{' '}
                <strong>Check for Updates</strong> anytime to scan for new verified releases.
              </p>
            )}

            <ul className={cx(styles, 'updates-preflight')} aria-label="Update preflight checks">
              {updates.preflight_checks.map((check) => (
                <li key={check.id} className={cx(styles, 'updates-preflight-item')}>
                  <span
                    className={cx(
                      styles,
                      `updates-preflight-badge ${
                        check.status === 'pass' ? 'is-pass' : check.status === 'warn' ? 'is-warn' : 'is-fail'
                      }`
                    )}
                    translate="no"
                  >
                    {check.status === 'pass' ? 'PASS' : check.status === 'warn' ? 'WARN' : 'FAIL'}
                  </span>
                  <span className={cx(styles, 'updates-preflight-text')}>
                    <span className={cx(styles, 'updates-preflight-label')}>{check.label}</span>
                    <span className={cx(styles, 'updates-preflight-detail')}>{check.detail}</span>
                  </span>
                </li>
              ))}
            </ul>

            {release && updates.supports_live_apply && (
              <>
                <label className={cx(styles, 'updates-check-row')}>
                  <input
                    type="checkbox"
                    checked={createBackup}
                    onChange={(e) => {
                      setCreateBackup(e.target.checked);
                    }}
                    disabled={busyAction !== null}
                  />
                  <span>
                    Save a backup checkpoint before updating (recommended — lets you roll back in one click)
                  </span>
                </label>

                {isMajorRelease && (
                  <label className={cx(styles, 'updates-check-row')}>
                    <input
                      type="checkbox"
                      checked={confirmMajor}
                      onChange={(e) => {
                        setConfirmMajor(e.target.checked);
                      }}
                      disabled={busyAction !== null}
                    />
                    <span>
                      I have reviewed the major upgrade notes
                      {release.breaking_notes ? ` (${release.breaking_notes})` : ''} and want to install{' '}
                      <span translate="no">v{release.version}</span>.
                    </span>
                  </label>
                )}

                <div className={cx(styles, 'updates-btn-row')}>
                  <button
                    type="button"
                    className={cx(styles, 'updates-btn-primary')}
                    disabled={!canClickApply}
                    onClick={() => {
                      void handleApply();
                    }}
                  >
                    {busyAction === 'apply'
                      ? `Updating to v${release.version}…`
                      : `Update to v${release.version}`}
                  </button>
                </div>
              </>
            )}

            {release &&
              !updates.supports_live_apply &&
              (updates.deployment_mode === 'live_server' ? (
                <p className={cx(styles, 'updates-summary')}>
                  This live Cloudflare Worker detects verified releases and runs preflight checks, but
                  in-panel one-click apply requires configuring a deploy hook or self-update adapter. To
                  upgrade to <span translate="no">v{release.version}</span> via CLI, bump{' '}
                  <code translate="no">@kinloom/*</code>, run{' '}
                  <code translate="no">npx kinloom migrate --remote</code>, and run{' '}
                  <code translate="no">npx wrangler deploy</code>.
                </p>
              ) : (
                <p className={cx(styles, 'updates-summary')}>
                  Automated GitHub Pull Requests update this static site and verify your build before it goes
                  live. Merge the open Kinloom update PR in GitHub to upgrade to{' '}
                  <span translate="no">v{release.version}</span>.
                </p>
              ))}
          </div>

          <div className={cx(styles, 'updates-card')} data-testid="site-updates-policy-card">
            <h3 className={cx(styles, 'updates-card-title')}>
              <span>Automatic Update Policy</span>
              {policyDirty && <span className={cx(styles, 'updates-pill is-warn')}>Unsaved changes</span>}
            </h3>

            <fieldset className={cx(styles, 'updates-radio-fieldset')}>
              <legend className={cx(styles, 'updates-radio-legend')}>Update cadence</legend>
              <div className={cx(styles, 'updates-radio-group')}>
                <label className={cx(styles, 'updates-radio-card')}>
                  <input
                    type="radio"
                    name="kinloom-auto-update-mode"
                    value="patch_only"
                    checked={policyMode === 'patch_only'}
                    onChange={() => {
                      setPolicyMode('patch_only');
                      setPolicySavedNotice(null);
                    }}
                    disabled={busyAction !== null}
                  />
                  <span>
                    <span className={cx(styles, 'updates-radio-title')}>
                      Patch updates only (recommended)
                    </span>
                    <span className={cx(styles, 'updates-radio-desc')}>
                      Automatically installs bug fixes and security patches during your maintenance window.
                    </span>
                  </span>
                </label>

                <label className={cx(styles, 'updates-radio-card')}>
                  <input
                    type="radio"
                    name="kinloom-auto-update-mode"
                    value="minor_and_patch"
                    checked={policyMode === 'minor_and_patch'}
                    onChange={() => {
                      setPolicyMode('minor_and_patch');
                      setPolicySavedNotice(null);
                    }}
                    disabled={busyAction !== null}
                  />
                  <span>
                    <span className={cx(styles, 'updates-radio-title')}>Minor &amp; patch updates</span>
                    <span className={cx(styles, 'updates-radio-desc')}>
                      Installs new features and patches automatically; major upgrades always wait for you.
                    </span>
                  </span>
                </label>

                <label className={cx(styles, 'updates-radio-card')}>
                  <input
                    type="radio"
                    name="kinloom-auto-update-mode"
                    value="manual"
                    checked={policyMode === 'manual'}
                    onChange={() => {
                      setPolicyMode('manual');
                      setPolicySavedNotice(null);
                    }}
                    disabled={busyAction !== null}
                  />
                  <span>
                    <span className={cx(styles, 'updates-radio-title')}>Manual updates only</span>
                    <span className={cx(styles, 'updates-radio-desc')}>
                      Checks for releases and shows them here, but never installs automatically.
                    </span>
                  </span>
                </label>
              </div>
            </fieldset>

            <label className={cx(styles, 'updates-check-row')}>
              <input
                type="checkbox"
                checked={autoBackup}
                onChange={(e) => {
                  setAutoBackup(e.target.checked);
                  setPolicySavedNotice(null);
                }}
                disabled={busyAction !== null}
              />
              <span>Always create a data backup checkpoint before updating</span>
            </label>

            <label className={cx(styles, 'updates-check-row')}>
              <input
                type="checkbox"
                checked={autoRollback}
                onChange={(e) => {
                  setAutoRollback(e.target.checked);
                  setPolicySavedNotice(null);
                }}
                disabled={busyAction !== null}
              />
              <span>Automatically roll back if the post-update health check fails</span>
            </label>

            <div className={cx(styles, 'updates-btn-row')}>
              <button
                type="button"
                className={cx(styles, 'updates-btn-secondary')}
                disabled={busyAction !== null}
                onClick={() => {
                  void handleSavePolicy();
                }}
              >
                {busyAction === 'policy' ? 'Saving…' : 'Save Update Policy'}
              </button>
              {policySavedNotice && (
                <span className={cx(styles, 'updates-pill is-pass')} role="status">
                  ✓ {policySavedNotice}
                </span>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {updates && (
        <div className={cx(styles, 'updates-card')}>
          <h3 id="admin-checkpoints-heading" className={cx(styles, 'updates-card-title')}>
            Safety Checkpoints &amp; Rollback
          </h3>
          {updates.checkpoints.length === 0 ? (
            <p className={cx(styles, 'updates-empty')}>
              No update checkpoints yet. Kinloom creates a safety checkpoint automatically before your first
              update.
            </p>
          ) : (
            <div
              // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard-scrollable responsive table region per WCAG
              tabIndex={0}
              role="region"
              aria-labelledby="admin-checkpoints-heading"
              className={cx(styles, 'updates-table-wrap')}
            >
              <table className={cx(styles, 'updates-table')}>
                <thead>
                  <tr>
                    <th scope="col">Version Transition</th>
                    <th scope="col" className={cx(styles, 'is-num')}>
                      Revision
                    </th>
                    <th scope="col" className={cx(styles, 'is-num')}>
                      Entities
                    </th>
                    <th scope="col">Backup Snapshot</th>
                    {updates.supports_live_apply && (
                      <th scope="col" className={cx(styles, 'is-actions')}>
                        Actions
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {updates.checkpoints.map((cp) => {
                    const isConfirming = pendingRollbackId === cp.checkpoint_id;
                    const colCount = updates.supports_live_apply ? 5 : 4;
                    const cpCopyKey = `cp:${cp.checkpoint_id}`;
                    return (
                      <Fragment key={cp.checkpoint_id}>
                        <tr>
                          <td className={cx(styles, 'updates-primary-cell')}>
                            <strong translate="no">
                              v{cp.from_version} → v{cp.target_version}
                            </strong>
                            <span className={cx(styles, 'updates-id-group')}>
                              <span
                                className={cx(styles, 'updates-checkpoint-id')}
                                translate="no"
                                title={cp.checkpoint_id}
                              >
                                {middleTruncateIdentifier(cp.checkpoint_id, 12, 6)}
                              </span>
                              <button
                                type="button"
                                className={cx(styles, 'updates-copy-chip')}
                                aria-label={`Copy checkpoint ID ${cp.checkpoint_id}`}
                                title={cp.checkpoint_id}
                                onClick={() => {
                                  handleCopyIdentifier(cpCopyKey, cp.checkpoint_id);
                                }}
                              >
                                {copiedIdKey === cpCopyKey ? 'Copied' : 'Copy ID'}
                              </button>
                            </span>
                          </td>
                          <td data-label="Revision" className={cx(styles, 'is-num')} translate="no">
                            r{cp.head_revision_id}
                          </td>
                          <td data-label="Entities" className={cx(styles, 'is-num')} translate="no">
                            {cp.entity_count.toLocaleString('en-US')}
                          </td>
                          <td data-label="Backup Snapshot">
                            <span
                              className={cx(styles, 'updates-checkpoint-meta')}
                              translate="no"
                              title={cp.backup_ref}
                            >
                              {middleTruncateIdentifier(cp.backup_ref, 20, 12)}
                            </span>
                          </td>
                          {updates.supports_live_apply && (
                            <td className={cx(styles, 'is-actions')}>
                              {!isConfirming && (
                                <button
                                  type="button"
                                  className={cx(styles, 'updates-btn-secondary updates-btn-compact')}
                                  disabled={busyAction !== null}
                                  onClick={() => {
                                    setPendingRollbackId(cp.checkpoint_id);
                                    setRestoreDataSnapshot(false);
                                  }}
                                >
                                  Restore v{cp.from_version}
                                </button>
                              )}
                            </td>
                          )}
                        </tr>
                        {isConfirming && (
                          <tr className={cx(styles, 'updates-rollback-row')}>
                            <td colSpan={colCount}>
                              <div className={cx(styles, 'updates-rollback-confirm')}>
                                <div>
                                  <strong>Restore Kinloom to v{cp.from_version}?</strong> By default, this
                                  rolls back only the Kinloom app version so your recent family archive edits
                                  stay intact.
                                </div>
                                <label className={cx(styles, 'updates-check-row')}>
                                  <input
                                    type="checkbox"
                                    checked={restoreDataSnapshot}
                                    onChange={(e) => {
                                      setRestoreDataSnapshot(e.target.checked);
                                    }}
                                    disabled={busyAction !== null}
                                  />
                                  <span>
                                    Also restore family archive data to snapshot{' '}
                                    <span translate="no">r{cp.head_revision_id}</span> (overwrites newer edits
                                    — use only if data was corrupted)
                                  </span>
                                </label>
                                <div className={cx(styles, 'updates-btn-row')}>
                                  <button
                                    type="button"
                                    className={cx(styles, 'updates-btn-primary')}
                                    disabled={busyAction !== null}
                                    onClick={() => {
                                      void handleConfirmRollback(cp.checkpoint_id);
                                    }}
                                  >
                                    {busyAction === 'rollback'
                                      ? 'Restoring…'
                                      : `Confirm Restore v${cp.from_version}`}
                                  </button>
                                  <button
                                    type="button"
                                    className={cx(styles, 'updates-btn-secondary')}
                                    disabled={busyAction !== null}
                                    onClick={() => {
                                      setPendingRollbackId(null);
                                    }}
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
