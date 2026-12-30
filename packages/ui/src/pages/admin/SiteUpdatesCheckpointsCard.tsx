import type { AdminSiteUpdatesResponse } from '@kinloom/core';
import type React from 'react';
import { Fragment } from 'react';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import { cx } from '../../lib/cx.js';
import { middleTruncateIdentifier } from './adminHelpers.js';
import styles from './SiteUpdatesSection.module.css';

export interface SiteUpdatesCheckpointsCardProps {
  readonly updates: AdminSiteUpdatesResponse;
  readonly busyAction: 'check' | 'policy' | 'apply' | 'rollback' | null;
  readonly copiedIdKey: string | null;
  readonly pendingRollbackId: string | null;
  readonly onCopyIdentifier: (key: string, value: string) => void;
  readonly onStartRollback: (checkpointId: string) => void;
  readonly onCancelRollback: () => void;
  readonly onConfirmRollback: (checkpointId: string) => Promise<void>;
}

export const SiteUpdatesCheckpointsCard: React.FC<SiteUpdatesCheckpointsCardProps> = ({
  updates,
  busyAction,
  copiedIdKey,
  pendingRollbackId,
  onCopyIdentifier,
  onStartRollback,
  onCancelRollback,
  onConfirmRollback,
}) => (
  <div className={cx(styles, 'updates-card')}>
    <h3 id="admin-checkpoints-heading" className={cx(styles, 'updates-card-title')}>
      Version Checkpoints &amp; Rollback
    </h3>
    {updates.checkpoints.length === 0 ? (
      <p className={cx(styles, 'updates-empty')}>
        No update checkpoints yet. Kinloom records a version checkpoint automatically before your first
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
              <th scope="col">Checkpoint Metadata</th>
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
              const copyIdLabel = copiedIdKey === cpCopyKey ? 'Copied' : 'Copy ID';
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
                          aria-label={buildAccessibleName(copyIdLabel, `checkpoint ${cp.checkpoint_id}`)}
                          title={cp.checkpoint_id}
                          onClick={() => {
                            onCopyIdentifier(cpCopyKey, cp.checkpoint_id);
                          }}
                        >
                          {copyIdLabel}
                        </button>
                      </span>
                    </td>
                    <td data-label="Revision" className={cx(styles, 'is-num')} translate="no">
                      r{cp.head_revision_id}
                    </td>
                    <td data-label="Entities" className={cx(styles, 'is-num')} translate="no">
                      {cp.entity_count.toLocaleString('en-US')}
                    </td>
                    <td data-label="Checkpoint Metadata">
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
                              onStartRollback(cp.checkpoint_id);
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
                            <strong>Restore Kinloom to v{cp.from_version}?</strong> This rolls back the
                            Kinloom app version only so your recent family archive edits stay intact. Archive
                            database rows are not changed; use off-site backups, D1 SQL exports, or Cloudflare
                            D1 Time Travel to restore archive data.
                          </div>
                          <div className={cx(styles, 'updates-btn-row')}>
                            <button
                              type="button"
                              className={cx(styles, 'updates-btn-primary')}
                              disabled={busyAction !== null}
                              onClick={() => {
                                void onConfirmRollback(cp.checkpoint_id);
                              }}
                            >
                              {busyAction === 'rollback' ? 'Restoring…' : `Restore v${cp.from_version}`}
                            </button>
                            <button
                              type="button"
                              className={cx(styles, 'updates-btn-secondary')}
                              disabled={busyAction !== null}
                              onClick={onCancelRollback}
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
);
