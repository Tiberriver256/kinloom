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
import { ADMIN_TAB_LABELS } from '../../lib/vocabulary.js';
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
            {ADMIN_TAB_LABELS.updates}
          </h2>
          <p className={cx(styles, 'updates-subtitle')}>
            Upgrade Kinloom directly from this panel without extra repository credentials. Kinloom backs up
            your family archive data automatically before any change.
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
          restoreDataSnapshot={state.restoreDataSnapshot}
          onCopyIdentifier={state.handleCopyIdentifier}
          onStartRollback={(checkpointId) => {
            state.setPendingRollbackId(checkpointId);
            state.setRestoreDataSnapshot(false);
          }}
          onCancelRollback={() => {
            state.setPendingRollbackId(null);
          }}
          onRestoreDataSnapshotChange={state.setRestoreDataSnapshot}
          onConfirmRollback={state.handleConfirmRollback}
        />
      )}
    </section>
  );
};
