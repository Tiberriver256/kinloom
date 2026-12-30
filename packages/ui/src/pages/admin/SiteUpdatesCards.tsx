import type { AdminSiteUpdatesResponse, AutoUpdateMode, SiteUpdateRunRecord } from '@kinloom/core';
import type React from 'react';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import { cx } from '../../lib/cx.js';
import { formatTabularIsoDate, middleTruncateIdentifier } from './adminHelpers.js';
import styles from './SiteUpdatesSection.module.css';

function formatBumpBadge(bumpKind: string): { label: string; tone: 'is-pass' | 'is-warn' | 'is-fail' } {
  if (bumpKind === 'major') {
    return { label: 'Major — Review before updating', tone: 'is-warn' };
  }
  if (bumpKind === 'minor') {
    return { label: 'Minor — New features', tone: 'is-pass' };
  }
  return { label: 'Patch — Bug fixes & security', tone: 'is-pass' };
}

function getRunBannerTone(status: SiteUpdateRunRecord['status']): string {
  if (status === 'succeeded') {
    return 'updates-banner is-pass';
  }
  if (status === 'rolled_back') {
    return 'updates-banner is-warn';
  }
  return 'updates-banner is-fail';
}

function formatRunHeadline(run: SiteUpdateRunRecord): string {
  if (run.kind === 'rollback') {
    return run.status === 'succeeded'
      ? `✓ Restored Kinloom to v${run.to_version}`
      : `Rollback to v${run.to_version} failed`;
  }
  if (run.status === 'succeeded') {
    return `✓ Updated Kinloom from v${run.from_version} to v${run.to_version}`;
  }
  if (run.status === 'rolled_back') {
    return `Automatic rollback protected your site — restored v${run.to_version}`;
  }
  return `Update to v${run.to_version} stopped safely`;
}

function formatPreflightBadge(status: string): { label: string; tone: string } {
  if (status === 'pass') {
    return { label: 'PASS', tone: 'is-pass' };
  }
  if (status === 'warn') {
    return { label: 'WARN', tone: 'is-warn' };
  }
  return { label: 'FAIL', tone: 'is-fail' };
}

export const SiteUpdatesPillRow: React.FC<{ readonly updates: AdminSiteUpdatesResponse }> = ({ updates }) => (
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
);

export const SiteUpdateRunBanner: React.FC<{ readonly run: SiteUpdateRunRecord }> = ({ run }) => (
  <div
    className={cx(styles, getRunBannerTone(run.status))}
    role="status"
    data-testid="site-update-run-banner"
  >
    <strong>{formatRunHeadline(run)}</strong>
    {run.error_message && <div>{run.error_message}</div>}
    <ul className={cx(styles, 'updates-steps')}>
      {run.steps.map((s) => (
        <li key={`${run.run_id}-${s.step}`} className={cx(styles, 'updates-step-item')}>
          <span className={cx(styles, 'updates-step-name')} translate="no">
            {s.status === 'pass' ? '✓' : s.status === 'fail' ? '✕' : '–'} {s.step}
          </span>
          <span className={cx(styles, 'updates-step-detail')}>{s.detail}</span>
          {typeof s.duration_ms === 'number' && s.duration_ms > 0 && (
            <span className={cx(styles, 'updates-step-duration')} translate="no">
              {`${s.duration_ms}\u00A0ms`}
            </span>
          )}
        </li>
      ))}
    </ul>
  </div>
);

type AvailableRelease = NonNullable<AdminSiteUpdatesResponse['available_release']>;

const ReleaseDetailsBlock: React.FC<{
  readonly release: AvailableRelease;
  readonly copiedIdKey: string | null;
  readonly onCopyIdentifier: (key: string, value: string) => void;
}> = ({ release, copiedIdKey, onCopyIdentifier }) => {
  const releaseSha = release.sha256 ?? null;
  const copyShaLabel = copiedIdKey === 'release-sha' ? 'Copied' : 'Copy SHA-256';
  return (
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
              aria-label={buildAccessibleName(copyShaLabel, 'release SHA-256 digest')}
              title={releaseSha}
              onClick={() => {
                onCopyIdentifier('release-sha', releaseSha);
              }}
            >
              {copyShaLabel}
            </button>
          </span>
        )}
      </div>
    </>
  );
};

const ReleaseApplyControls: React.FC<{
  readonly release: AvailableRelease;
  readonly busyAction: 'check' | 'policy' | 'apply' | 'rollback' | null;
  readonly createBackup: boolean;
  readonly confirmMajor: boolean;
  readonly canClickApply: boolean;
  readonly onCreateBackupChange: (next: boolean) => void;
  readonly onConfirmMajorChange: (next: boolean) => void;
  readonly onApply: () => Promise<void>;
}> = ({
  release,
  busyAction,
  createBackup,
  confirmMajor,
  canClickApply,
  onCreateBackupChange,
  onConfirmMajorChange,
  onApply,
}) => (
  <>
    <label className={cx(styles, 'updates-check-row')}>
      <input
        type="checkbox"
        checked={createBackup}
        onChange={(e) => {
          onCreateBackupChange(e.target.checked);
        }}
        disabled={busyAction !== null}
      />
      <span>
        Record a version checkpoint before updating (recommended so you can roll back the app version in one
        step)
      </span>
    </label>

    {release.bump_kind === 'major' && (
      <label className={cx(styles, 'updates-check-row')}>
        <input
          type="checkbox"
          checked={confirmMajor}
          onChange={(e) => {
            onConfirmMajorChange(e.target.checked);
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
          void onApply();
        }}
      >
        {busyAction === 'apply' ? `Updating to v${release.version}…` : `Update to v${release.version}`}
      </button>
    </div>
  </>
);

const ReleaseManualUpgradeNote: React.FC<{
  readonly version: string;
  readonly deploymentMode: AdminSiteUpdatesResponse['deployment_mode'];
}> = ({ version, deploymentMode }) =>
  deploymentMode === 'live_server' ? (
    <p className={cx(styles, 'updates-summary')}>
      This live Cloudflare Worker detects verified releases and runs preflight checks, but in-panel
      single-step apply requires configuring a deploy hook or self-update adapter. To upgrade to{' '}
      {/* check-prose-disable-next-line */}
      <span translate="no">v{version}</span> via CLI, bump <code translate="no">@kinloom/*</code>, run{' '}
      {/* check-prose-disable-next-line */}
      <code translate="no">npx kinloom migrate --remote</code>, and run{' '}
      <code translate="no">npx wrangler deploy</code>.
    </p>
  ) : (
    <p className={cx(styles, 'updates-summary')}>
      {/* check-prose-disable-next-line */}
      Automated GitHub Pull Requests update this static site and verify your build before it goes live. Merge
      the open Kinloom update PR in GitHub to upgrade to <span translate="no">v{version}</span>.
    </p>
  );

export interface SiteUpdatesReleaseCardProps {
  readonly updates: AdminSiteUpdatesResponse;
  readonly busyAction: 'check' | 'policy' | 'apply' | 'rollback' | null;
  readonly copiedIdKey: string | null;
  readonly createBackup: boolean;
  readonly confirmMajor: boolean;
  readonly canClickApply: boolean;
  readonly onCopyIdentifier: (key: string, value: string) => void;
  readonly onCreateBackupChange: (next: boolean) => void;
  readonly onConfirmMajorChange: (next: boolean) => void;
  readonly onApply: () => Promise<void>;
}

export const SiteUpdatesReleaseCard: React.FC<SiteUpdatesReleaseCardProps> = ({
  updates,
  busyAction,
  copiedIdKey,
  createBackup,
  confirmMajor,
  canClickApply,
  onCopyIdentifier,
  onCreateBackupChange,
  onConfirmMajorChange,
  onApply,
}) => {
  const release = updates.available_release ?? null;
  const bumpBadge = release ? formatBumpBadge(release.bump_kind) : null;

  return (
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
        {bumpBadge && <span className={cx(styles, `updates-pill ${bumpBadge.tone}`)}>{bumpBadge.label}</span>}
      </h3>

      {release ? (
        <ReleaseDetailsBlock
          release={release}
          copiedIdKey={copiedIdKey}
          onCopyIdentifier={onCopyIdentifier}
        />
      ) : (
        <p className={cx(styles, 'updates-summary')}>
          You are running the latest verified release (<span translate="no">v{updates.current_version}</span>
          ). Select <strong>Check for Updates</strong> anytime to scan for new verified releases.
        </p>
      )}

      <ul className={cx(styles, 'updates-preflight')} aria-label="Update preflight checks">
        {updates.preflight_checks.map((check) => {
          const badge = formatPreflightBadge(check.status);
          return (
            <li key={check.id} className={cx(styles, 'updates-preflight-item')}>
              <span className={cx(styles, `updates-preflight-badge ${badge.tone}`)} translate="no">
                {badge.label}
              </span>
              <span className={cx(styles, 'updates-preflight-text')}>
                <span className={cx(styles, 'updates-preflight-label')}>{check.label}</span>
                <span className={cx(styles, 'updates-preflight-detail')}>{check.detail}</span>
              </span>
            </li>
          );
        })}
      </ul>

      {release && updates.supports_live_apply && (
        <ReleaseApplyControls
          release={release}
          busyAction={busyAction}
          createBackup={createBackup}
          confirmMajor={confirmMajor}
          canClickApply={canClickApply}
          onCreateBackupChange={onCreateBackupChange}
          onConfirmMajorChange={onConfirmMajorChange}
          onApply={onApply}
        />
      )}

      {release && !updates.supports_live_apply && (
        <ReleaseManualUpgradeNote version={release.version} deploymentMode={updates.deployment_mode} />
      )}
    </div>
  );
};

function buildPolicyOptions(maintenanceWindowUtc: string): readonly {
  readonly value: AutoUpdateMode;
  readonly title: string;
  readonly description: string;
}[] {
  return [
    {
      value: 'patch_only',
      title: 'Patch updates only (recommended)',
      description: `Automatically installs bug fixes and security patches during the ${maintenanceWindowUtc} UTC maintenance window.`,
    },
    {
      value: 'minor_and_patch',
      title: 'Minor & patch updates',
      description: `Installs new features and patches automatically during the ${maintenanceWindowUtc} UTC window; major upgrades always wait for you.`,
    },
    {
      value: 'manual',
      title: 'Manual updates only',
      description: 'Checks for releases and shows them here, but never installs automatically.',
    },
  ];
}

export interface SiteUpdatesPolicyCardProps {
  readonly policyMode: AutoUpdateMode;
  readonly autoBackup: boolean;
  readonly autoRollback: boolean;
  readonly maintenanceWindowUtc: string;
  readonly policyDirty: boolean;
  readonly busyAction: 'check' | 'policy' | 'apply' | 'rollback' | null;
  readonly policySavedNotice: string | null;
  readonly onPolicyModeChange: (mode: AutoUpdateMode) => void;
  readonly onAutoBackupChange: (checked: boolean) => void;
  readonly onAutoRollbackChange: (checked: boolean) => void;
  readonly onSavePolicy: () => Promise<void>;
}

export const SiteUpdatesPolicyCard: React.FC<SiteUpdatesPolicyCardProps> = ({
  policyMode,
  autoBackup,
  autoRollback,
  maintenanceWindowUtc,
  policyDirty,
  busyAction,
  policySavedNotice,
  onPolicyModeChange,
  onAutoBackupChange,
  onAutoRollbackChange,
  onSavePolicy,
}) => {
  const policyOptions = buildPolicyOptions(maintenanceWindowUtc);
  return (
    <div className={cx(styles, 'updates-card')} data-testid="site-updates-policy-card">
      <h3 className={cx(styles, 'updates-card-title')}>
        <span>Automatic Update Policy</span>
        {policyDirty && <span className={cx(styles, 'updates-pill is-warn')}>Unsaved changes</span>}
      </h3>

      <fieldset className={cx(styles, 'updates-radio-fieldset')}>
        <legend className={cx(styles, 'updates-radio-legend')}>Update cadence</legend>
        <div className={cx(styles, 'updates-radio-group')}>
          {policyOptions.map((option) => (
            <label key={option.value} className={cx(styles, 'updates-radio-card')}>
              <input
                type="radio"
                name="kinloom-auto-update-mode"
                value={option.value}
                checked={policyMode === option.value}
                onChange={() => {
                  onPolicyModeChange(option.value);
                }}
                disabled={busyAction !== null}
              />
              <span>
                <span className={cx(styles, 'updates-radio-title')}>{option.title}</span>
                <span className={cx(styles, 'updates-radio-desc')}>{option.description}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <label className={cx(styles, 'updates-check-row')}>
        <input
          type="checkbox"
          checked={autoBackup}
          onChange={(e) => {
            onAutoBackupChange(e.target.checked);
          }}
          disabled={busyAction !== null}
        />
        <span>Always record a version checkpoint before updating</span>
      </label>

      <label className={cx(styles, 'updates-check-row')}>
        <input
          type="checkbox"
          checked={autoRollback}
          onChange={(e) => {
            onAutoRollbackChange(e.target.checked);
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
            void onSavePolicy();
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
  );
};
