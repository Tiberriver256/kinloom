import type { UserRecord } from '@kinloom/core';
import type React from 'react';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiFormStyles from '../../components/wiki/WikiForms.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { cx, joinClasses } from '../../lib/cx.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import navStyles from './AdminNavShell.module.css';
import { type AdminConfirmState, formatTabularIsoDate } from './adminHelpers.js';

export interface MembersSectionProps {
  readonly users: readonly UserRecord[];
  readonly adminCount: number;
  readonly currentAdminEmail: string | null;
  readonly busyKey: string | null;
  readonly pendingConfirm: AdminConfirmState | null;
  readonly onSetPendingConfirm: (next: AdminConfirmState | null) => void;
  readonly onToggleRole: (user: UserRecord) => Promise<void>;
}

export const MembersSection: React.FC<MembersSectionProps> = ({
  users,
  adminCount,
  currentAdminEmail,
  busyKey,
  pendingConfirm,
  onSetPendingConfirm,
  onToggleRole,
}) => (
  <section
    className={joinClasses(cx(layoutStyles, 'place-map-box'), cx(navStyles, 'admin-anchor-section'))}
    aria-labelledby="admin-members-heading"
  >
    <h2 id="admin-members-heading" className={cx(wikiPanelStyles, 'wiki-section-title')}>
      Enrolled Family Members
    </h2>
    {users.length === 0 ? (
      <p className={cx(controlStyles, 'empty-ring-note')}>No enrolled members found.</p>
    ) : (
      <div
        // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard-scrollable responsive table region per WCAG
        tabIndex={0}
        role="region"
        aria-labelledby="admin-members-heading"
        className={cx(navStyles, 'admin-table-wrap')}
      >
        <table className={cx(navStyles, 'admin-table')}>
          <thead>
            <tr>
              <th scope="col">Member</th>
              <th scope="col">Role</th>
              <th scope="col">Added</th>
              <th scope="col" className={cx(navStyles, 'is-actions')}>
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            {users.map((user) => {
              const isSelf = currentAdminEmail !== null && user.email.toLowerCase() === currentAdminEmail;
              const demoteBlocked = user.role === 'admin' && (isSelf || adminCount <= 1);
              const demoteBlockedReason = isSelf
                ? 'You cannot demote your own admin account.'
                : 'This archive requires at least one administrator.';
              const confirmingDemote =
                pendingConfirm?.kind === 'demote' && pendingConfirm.email === user.email;
              const isRowBusy = busyKey === `role:${user.email}`;

              return (
                <tr
                  key={user.email}
                  className={joinClasses(
                    cx(wikiPanelStyles, 'wiki-admin-row'),
                    cx(navStyles, 'admin-table-row')
                  )}
                >
                  <td className={cx(navStyles, 'admin-primary-cell')}>
                    <span className={cx(navStyles, 'admin-primary-name')}>
                      <span>{user.display_name}</span>
                      {isSelf && <span className={cx(wikiChromeStyles, 'wiki-role-chip is-self')}>You</span>}
                    </span>
                    <span className={cx(navStyles, 'admin-cell-sub')} translate="no">
                      {user.email}
                    </span>
                    {demoteBlocked && (
                      <span className={cx(navStyles, 'admin-cell-guard')}>{demoteBlockedReason}</span>
                    )}
                  </td>
                  <td>
                    <span
                      className={joinClasses(
                        cx(wikiChromeStyles, 'wiki-role-chip'),
                        cx(navStyles, 'admin-nowrap-chip')
                      )}
                    >
                      {user.role === 'admin' ? 'Admin' : 'Editor'}
                    </span>
                  </td>
                  <td data-label="Added" className={cx(navStyles, 'admin-date-cell')} translate="no">
                    <time dateTime={user.added_at} title={user.added_at}>
                      {formatTabularIsoDate(user.added_at, false)}
                    </time>
                  </td>
                  <td className={cx(navStyles, 'is-actions')}>
                    {confirmingDemote ? (
                      <div className={cx(navStyles, 'admin-confirm-stack')}>
                        <span className={cx(navStyles, 'admin-confirm-consequence')}>
                          Removes site administration access; archive editing permissions remain.
                        </span>
                        <div className={cx(navStyles, 'admin-action-cluster')}>
                          <button
                            type="button"
                            className={joinClasses(
                              cx(controlStyles, 'pill-btn'),
                              cx(wikiFormStyles, 'wiki-danger-btn')
                            )}
                            disabled={busyKey !== null}
                            onClick={() => {
                              void onToggleRole(user);
                            }}
                          >
                            Confirm Demote
                          </button>
                          <button
                            type="button"
                            className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
                            disabled={busyKey !== null}
                            onClick={() => {
                              onSetPendingConfirm(null);
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
                        disabled={busyKey !== null || demoteBlocked}
                        title={demoteBlocked ? demoteBlockedReason : undefined}
                        onClick={() => {
                          if (user.role === 'admin') {
                            onSetPendingConfirm({ kind: 'demote', email: user.email });
                          } else {
                            void onToggleRole(user);
                          }
                        }}
                      >
                        {isRowBusy
                          ? 'Updating…'
                          : user.role === 'admin'
                            ? 'Demote to Editor'
                            : 'Promote to Admin'}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    )}
  </section>
);
