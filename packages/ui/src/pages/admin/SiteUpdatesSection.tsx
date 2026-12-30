import type {
  AdminSiteUpdatesResponse,
  ApplySiteUpdateRequest,
  RollbackSiteUpdateRequest,
  SiteUpdateMutationResponse,
  UpdateSiteUpdatePolicyRequest,
} from '@kinloom/core';
import type React from 'react';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { cx } from '../../lib/cx.js';
import layoutStyles from '../../styles/Layout.module.css';
import {
  SiteUpdateRunBanner,
  SiteUpdatesPillRow,
  SiteUpdatesPolicyCard,
  SiteUpdatesReleaseCard,
} from './SiteUpdatesCards.js';
import { SiteUpdatesCheckpointsCard } from './SiteUpdatesCheckpointsCard.js';
import styles from './SiteUpdatesSection.module.css';
import { useSiteUpdatesState } from './useSiteUpdatesState.js';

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
  const state = useSiteUpdatesState({
    updates,
    onCheckUpdates,
    onUpdatePolicy,
    onApplyUpdate,
    onRollbackUpdate,
  });

  if (!supported) {
    return null;
  }

  const bannerError = state.actionError ?? error;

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
            {updates && !updates.supports_live_apply
              ? 'Inspect verified Kinloom releases and preflight checks. Configure a self-update adapter or deploy hook to install from this panel.'
              : 'Upgrade Kinloom from this panel without GitHub write tokens. Before each update, Kinloom records a version checkpoint so you can roll back the app version. Use off-site backups, D1 SQL exports, or Cloudflare D1 Time Travel for full archive data backups.'}
          </p>
        </div>
        <div className={cx(styles, 'updates-actions')}>
          <button
            type="button"
            className={cx(styles, 'updates-btn-secondary')}
            onClick={() => {
              void state.handleCheck();
            }}
            disabled={loading || state.busyAction !== null}
          >
            {state.busyAction === 'check' ? 'Checking…' : 'Check for Updates'}
          </button>
        </div>
      </div>

      {updates && <SiteUpdatesPillRow updates={updates} />}

      {bannerError && (
        <div className={cx(styles, 'updates-banner is-fail')} role="alert">
          {bannerError}
        </div>
      )}

      {state.displayRun && <SiteUpdateRunBanner run={state.displayRun} />}

      {loading && !updates ? (
        <p className={cx(styles, 'updates-empty')}>Loading update status and preflight checks…</p>
      ) : updates ? (
        <div className={cx(styles, 'updates-grid')}>
          <SiteUpdatesReleaseCard
            updates={updates}
            busyAction={state.busyAction}
            copiedIdKey={state.copiedIdKey}
            createBackup={state.createBackup}
            confirmMajor={state.confirmMajor}
            canClickApply={state.canClickApply}
            onCopyIdentifier={state.handleCopyIdentifier}
            onCreateBackupChange={state.setCreateBackup}
            onConfirmMajorChange={state.setConfirmMajor}
            onApply={state.handleApply}
          />
          <SiteUpdatesPolicyCard
            policyMode={state.policyMode}
            autoBackup={state.autoBackup}
            autoRollback={state.autoRollback}
            maintenanceWindowUtc={updates.policy.maintenance_window_utc ?? '03:00-05:00'}
            policyDirty={state.policyDirty}
            busyAction={state.busyAction}
            policySavedNotice={state.policySavedNotice}
            onPolicyModeChange={(mode) => {
              state.setPolicyMode(mode);
              state.setPolicySavedNotice(null);
            }}
            onAutoBackupChange={(checked) => {
              state.setAutoBackup(checked);
              state.setPolicySavedNotice(null);
            }}
            onAutoRollbackChange={(checked) => {
              state.setAutoRollback(checked);
              state.setPolicySavedNotice(null);
            }}
            onSavePolicy={state.handleSavePolicy}
          />
        </div>
      ) : null}

      {updates && (
        <SiteUpdatesCheckpointsCard
          updates={updates}
          busyAction={state.busyAction}
          copiedIdKey={state.copiedIdKey}
          pendingRollbackId={state.pendingRollbackId}
          onCopyIdentifier={state.handleCopyIdentifier}
          onStartRollback={(checkpointId) => {
            state.setPendingRollbackId(checkpointId);
          }}
          onCancelRollback={() => {
            state.setPendingRollbackId(null);
          }}
          onConfirmRollback={state.handleConfirmRollback}
        />
      )}
    </section>
  );
};
