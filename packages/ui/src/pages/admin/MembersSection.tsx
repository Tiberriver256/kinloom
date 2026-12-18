import type { UserRecord, UserRole } from '@kinloom/core';
import type React from 'react';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiFormStyles from '../../components/wiki/WikiForms.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { cx, joinClasses } from '../../lib/cx.js';
import { formatUserRoleShortLabel, ROLE_DESCRIPTIONS } from '../../lib/discussionModel.js';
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
  readonly onUpdateRole?: ((user: UserRecord, nextRole: UserRole) => Promise<void>) | undefined;
  readonly canCreateUser?: boolean | undefined;
  readonly newMemberEmail?: string | undefined;
  readonly newMemberName?: string | undefined;
  readonly newMemberRole?: UserRole | undefined;
  readonly onNewMemberEmailChange?: ((value: string) => void) | undefined;
  readonly onNewMemberNameChange?: ((value: string) => void) | undefined;
  readonly onNewMemberRoleChange?: ((role: UserRole) => void) | undefined;
  readonly onCreateUser?: ((event: React.FormEvent) => Promise<void>) | undefined;
}

const ROLE_OPTIONS: readonly UserRole[] = ['viewer', 'editor', 'admin'];

export const MembersSection: React.FC<MembersSectionProps> = ({
  users,
  adminCount,
  currentAdminEmail,
  busyKey,
  pendingConfirm,
  onSetPendingConfirm,
  onToggleRole,
  onUpdateRole,
  canCreateUser = false,
  newMemberEmail = '',
  newMemberName = '',
  newMemberRole = 'viewer',
  onNewMemberEmailChange,
  onNewMemberNameChange,
  onNewMemberRoleChange,
  onCreateUser,
}) => (
  <section
    className={joinClasses(cx(layoutStyles, 'place-map-box'), cx(navStyles, 'admin-anchor-section'))}
    aria-labelledby="admin-members-heading"
  >
    <h2 id="admin-members-heading" className={cx(wikiPanelStyles, 'wiki-section-title')}>
      Enrolled Family Members
    </h2>
    {canCreateUser &&
      onCreateUser &&
      onNewMemberEmailChange &&
      onNewMemberNameChange &&
      onNewMemberRoleChange && (
        <form
          className={cx(wikiFormStyles, 'wiki-inline-form')}
          onSubmit={(event) => {
            void onCreateUser(event);
          }}
        >
          <label className={cx(wikiFormStyles, 'wiki-field wiki-inline-field-grow')}>
            <span className={cx(wikiFormStyles, 'wiki-field-label')}>Member email</span>
            <input
              type="email"
              className={joinClasses(cx(wikiFormStyles, 'wiki-input'), cx(navStyles, 'admin-mobile-input'))}
              placeholder="clara@example.com"
              value={newMemberEmail}
              onChange={(event) => {
                onNewMemberEmailChange(event.target.value);
              }}
            />
          </label>
          <label className={cx(wikiFormStyles, 'wiki-field wiki-inline-field-grow')}>
            <span className={cx(wikiFormStyles, 'wiki-field-label')}>Display name</span>
            <input
              type="text"
              className={joinClasses(cx(wikiFormStyles, 'wiki-input'), cx(navStyles, 'admin-mobile-input'))}
              placeholder="Clara Alder"
              value={newMemberName}
              onChange={(event) => {
                onNewMemberNameChange(event.target.value);
              }}
            />
          </label>
          <label className={cx(wikiFormStyles, 'wiki-field wiki-inline-field-grow')}>
            <span className={cx(wikiFormStyles, 'wiki-field-label')}>Role</span>
            <select
              className={joinClasses(cx(wikiFormStyles, 'wiki-input'), cx(navStyles, 'admin-mobile-input'))}
              value={newMemberRole}
              onChange={(event) => {
                onNewMemberRoleChange(event.target.value as UserRole);
              }}
            >
              {ROLE_OPTIONS.map((roleOption) => (
                <option key={roleOption} value={roleOption}>
                  {ROLE_DESCRIPTIONS[roleOption]}
                </option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            className={cx(wikiChromeStyles, 'wiki-btn-primary wiki-btn-sm')}
            disabled={!newMemberEmail.trim() || !newMemberName.trim() || busyKey !== null}
          >
            {busyKey === 'create_user' ? 'Adding…' : 'Add Member'}
          </button>
        </form>
      )}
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
                    {onUpdateRole && !demoteBlocked ? (
                      <select
                        className={cx(wikiFormStyles, 'wiki-input')}
                        aria-label={`Role for ${user.display_name}`}
                        disabled={busyKey !== null}
                        value={user.role}
                        onChange={(event) => {
                          const nextRole = event.target.value as UserRole;
                          if (user.role === 'admin' && nextRole !== 'admin') {
                            onSetPendingConfirm({ kind: 'demote', email: user.email, targetRole: nextRole });
                          } else {
                            void onUpdateRole(user, nextRole);
                          }
                        }}
                      >
                        {ROLE_OPTIONS.map((roleOption) => (
                          <option key={roleOption} value={roleOption}>
                            {ROLE_DESCRIPTIONS[roleOption]}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span
                        className={joinClasses(
                          cx(wikiChromeStyles, 'wiki-role-chip'),
                          cx(navStyles, 'admin-nowrap-chip')
                        )}
                      >
                        {formatUserRoleShortLabel(user.role)}
                      </span>
                    )}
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
                          {pendingConfirm?.kind === 'demote' && pendingConfirm.targetRole === 'viewer'
                            ? 'Removes site administration and editing access; read, comment, and research request permissions remain.'
                            : 'Removes site administration access; archive editing permissions remain.'}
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
                              const targetRole =
                                pendingConfirm?.kind === 'demote' ? pendingConfirm.targetRole : undefined;
                              if (onUpdateRole && targetRole) {
                                void onUpdateRole(user, targetRole);
                              } else {
                                void onToggleRole(user);
                              }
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
                            : user.role === 'viewer'
                              ? 'Promote to Editor'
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
