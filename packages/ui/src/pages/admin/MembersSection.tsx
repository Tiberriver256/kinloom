import type { UserRecord, UserRole } from '@kinloom/core';
import type React from 'react';
import { Select } from '../../components/Select.js';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiFormStyles from '../../components/wiki/WikiForms.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { cx, joinClasses } from '../../lib/cx.js';
import { formatUserRoleShortLabel } from '../../lib/discussionModel.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import { AdminConfirmStack, AdminTableRegion } from './AdminAccessPrimitives.js';
import navStyles from './AdminNavShell.module.css';
import { type AdminConfirmState, formatTabularIsoDate } from './adminHelpers.js';
import type { AdminEmailNotice } from './useAdminAccessData.js';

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
  readonly emailConfigured?: boolean | undefined;
  readonly newMemberEmail?: string | undefined;
  readonly newMemberName?: string | undefined;
  readonly newMemberRole?: UserRole | undefined;
  readonly sendWelcomeEmail?: boolean | undefined;
  readonly memberNotice?: AdminEmailNotice | null | undefined;
  readonly onNewMemberEmailChange?: ((value: string) => void) | undefined;
  readonly onNewMemberNameChange?: ((value: string) => void) | undefined;
  readonly onNewMemberRoleChange?: ((role: UserRole) => void) | undefined;
  readonly onSendWelcomeEmailChange?: ((checked: boolean) => void) | undefined;
  readonly onDismissMemberNotice?: (() => void) | undefined;
  readonly onCreateUser?: ((event: React.FormEvent) => Promise<void>) | undefined;
}

const ROLE_OPTIONS: readonly UserRole[] = ['viewer', 'editor', 'admin'];

const MEMBER_ROLE_DESCRIPTIONS: Readonly<Record<UserRole, string>> = {
  viewer: 'Viewer — Read, comment & request research (no invites)',
  editor: 'Editor — Edit records, upload media, create invites & answer research',
  admin: 'Admin — Manage members, invites, tokens, plugins & updates',
};

function getRoleActionLabel(role: UserRole, isBusy: boolean): string {
  if (isBusy) {
    return 'Updating…';
  }
  if (role === 'admin') {
    return 'Demote to Editor';
  }
  return role === 'viewer' ? 'Promote to Editor' : 'Promote to Admin';
}

interface AddMemberFormProps {
  readonly emailConfigured: boolean;
  readonly newMemberEmail: string;
  readonly newMemberName: string;
  readonly newMemberRole: UserRole;
  readonly sendWelcomeEmail: boolean;
  readonly busyKey: string | null;
  readonly onNewMemberEmailChange: (value: string) => void;
  readonly onNewMemberNameChange: (value: string) => void;
  readonly onNewMemberRoleChange: (role: UserRole) => void;
  readonly onSendWelcomeEmailChange?: ((checked: boolean) => void) | undefined;
  readonly onCreateUser: (event: React.FormEvent) => Promise<void>;
}

const AddMemberForm: React.FC<AddMemberFormProps> = ({
  emailConfigured,
  newMemberEmail,
  newMemberName,
  newMemberRole,
  sendWelcomeEmail,
  busyKey,
  onNewMemberEmailChange,
  onNewMemberNameChange,
  onNewMemberRoleChange,
  onSendWelcomeEmailChange,
  onCreateUser,
}) => {
  const submitLabel =
    busyKey === 'create_user'
      ? 'Adding…'
      : emailConfigured && sendWelcomeEmail
        ? 'Add & Email Member'
        : 'Add Member';
  return (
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
        <Select
          value={newMemberRole}
          onChange={(event) => {
            onNewMemberRoleChange(event.target.value as UserRole);
          }}
        >
          {ROLE_OPTIONS.map((roleOption) => (
            <option key={roleOption} value={roleOption}>
              {MEMBER_ROLE_DESCRIPTIONS[roleOption]}
            </option>
          ))}
        </Select>
      </label>
      {emailConfigured && onSendWelcomeEmailChange && (
        <label className={cx(navStyles, 'admin-checkbox-label')}>
          <input
            type="checkbox"
            className={cx(navStyles, 'admin-checkbox-input')}
            checked={sendWelcomeEmail}
            onChange={(event) => {
              onSendWelcomeEmailChange(event.currentTarget.checked);
            }}
          />
          <span>Send welcome email (includes archive sign-in link)</span>
        </label>
      )}
      <button
        type="submit"
        className={cx(wikiChromeStyles, 'wiki-btn-primary wiki-btn-sm')}
        disabled={!newMemberEmail.trim() || !newMemberName.trim() || busyKey !== null}
      >
        {submitLabel}
      </button>
    </form>
  );
};

function getDemoteConsequence(targetRole: UserRole | undefined): string {
  return targetRole === 'viewer'
    ? 'Immediately removes admin, editing, and invite-creation access on their next request. Read, comment, and research request permissions remain.'
    : 'Immediately removes site administration access on their next request. Editing and invite-creation permissions remain.';
}

interface MemberRoleActionCellProps {
  readonly user: UserRecord;
  readonly demoteBlocked: boolean;
  readonly demoteBlockedReason: string;
  readonly busyKey: string | null;
  readonly pendingConfirm: AdminConfirmState | null;
  readonly onSetPendingConfirm: (next: AdminConfirmState | null) => void;
  readonly onToggleRole: (user: UserRecord) => Promise<void>;
  readonly onUpdateRole?: ((user: UserRecord, nextRole: UserRole) => Promise<void>) | undefined;
}

const MemberRoleActionCell: React.FC<MemberRoleActionCellProps> = ({
  user,
  demoteBlocked,
  demoteBlockedReason,
  busyKey,
  pendingConfirm,
  onSetPendingConfirm,
  onToggleRole,
  onUpdateRole,
}) => {
  const isRowBusy = busyKey === `role:${user.email}`;
  if (pendingConfirm?.kind === 'demote' && pendingConfirm.email === user.email) {
    const targetRole = pendingConfirm.targetRole;
    return (
      <AdminConfirmStack
        consequence={getDemoteConsequence(targetRole)}
        confirmLabel="Confirm Demote"
        disabled={busyKey !== null}
        onConfirm={() => {
          if (onUpdateRole && targetRole) {
            void onUpdateRole(user, targetRole);
          } else {
            void onToggleRole(user);
          }
        }}
        onCancel={() => {
          onSetPendingConfirm(null);
        }}
      />
    );
  }
  if (pendingConfirm?.kind === 'promote' && pendingConfirm.email === user.email) {
    return (
      <AdminConfirmStack
        consequence={`Promote ${user.display_name} to Administrator? They will be able to manage members, view and edit plugin settings, and run site updates immediately.`}
        confirmLabel="Promote to Administrator"
        disabled={busyKey !== null}
        onConfirm={() => {
          if (onUpdateRole) {
            void onUpdateRole(user, 'admin');
          } else {
            void onToggleRole(user);
          }
        }}
        onCancel={() => {
          onSetPendingConfirm(null);
        }}
      />
    );
  }
  return (
    <button
      type="button"
      className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
      disabled={busyKey !== null || demoteBlocked}
      title={demoteBlocked ? demoteBlockedReason : undefined}
      onClick={() => {
        if (user.role === 'admin') {
          onSetPendingConfirm({ kind: 'demote', email: user.email });
        } else if (user.role === 'editor') {
          onSetPendingConfirm({ kind: 'promote', email: user.email });
        } else {
          void onToggleRole(user);
        }
      }}
    >
      {getRoleActionLabel(user.role, isRowBusy)}
    </button>
  );
};

interface MemberTableRowProps {
  readonly user: UserRecord;
  readonly adminCount: number;
  readonly currentAdminEmail: string | null;
  readonly busyKey: string | null;
  readonly pendingConfirm: AdminConfirmState | null;
  readonly onSetPendingConfirm: (next: AdminConfirmState | null) => void;
  readonly onToggleRole: (user: UserRecord) => Promise<void>;
  readonly onUpdateRole?: ((user: UserRecord, nextRole: UserRole) => Promise<void>) | undefined;
}

const MemberTableRow: React.FC<MemberTableRowProps> = ({
  user,
  adminCount,
  currentAdminEmail,
  busyKey,
  pendingConfirm,
  onSetPendingConfirm,
  onToggleRole,
  onUpdateRole,
}) => {
  const isSelf = currentAdminEmail !== null && user.email.toLowerCase() === currentAdminEmail;
  const demoteBlocked = user.role === 'admin' && (isSelf || adminCount <= 1);
  const demoteBlockedReason = isSelf
    ? 'You cannot demote your own admin account.'
    : 'This archive requires at least one administrator.';

  const handleSelectRole = (nextRole: UserRole): void => {
    if (user.role === 'admin' && nextRole !== 'admin') {
      onSetPendingConfirm({ kind: 'demote', email: user.email, targetRole: nextRole });
      return;
    }
    if (user.role !== 'admin' && nextRole === 'admin') {
      onSetPendingConfirm({ kind: 'promote', email: user.email });
      return;
    }
    if (onUpdateRole) {
      void onUpdateRole(user, nextRole);
    }
  };

  return (
    <tr className={joinClasses(cx(wikiPanelStyles, 'wiki-admin-row'), cx(navStyles, 'admin-table-row'))}>
      <td className={cx(navStyles, 'admin-primary-cell')}>
        <span className={cx(navStyles, 'admin-primary-name')}>
          <span>{user.display_name}</span>
          {isSelf && <span className={cx(wikiChromeStyles, 'wiki-role-chip is-self')}>You</span>}
        </span>
        <span className={cx(navStyles, 'admin-cell-sub')} translate="no">
          {user.email}
        </span>
        {demoteBlocked && <span className={cx(navStyles, 'admin-cell-guard')}>{demoteBlockedReason}</span>}
      </td>
      <td>
        {onUpdateRole && !demoteBlocked ? (
          <Select
            aria-label={`Role for ${user.display_name}`}
            disabled={busyKey !== null}
            value={user.role}
            onChange={(event) => {
              handleSelectRole(event.target.value as UserRole);
            }}
          >
            {ROLE_OPTIONS.map((roleOption) => (
              <option key={roleOption} value={roleOption}>
                {MEMBER_ROLE_DESCRIPTIONS[roleOption]}
              </option>
            ))}
          </Select>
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
        <MemberRoleActionCell
          user={user}
          demoteBlocked={demoteBlocked}
          demoteBlockedReason={demoteBlockedReason}
          busyKey={busyKey}
          pendingConfirm={pendingConfirm}
          onSetPendingConfirm={onSetPendingConfirm}
          onToggleRole={onToggleRole}
          onUpdateRole={onUpdateRole}
        />
      </td>
    </tr>
  );
};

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
  emailConfigured = false,
  newMemberEmail = '',
  newMemberName = '',
  newMemberRole = 'viewer',
  sendWelcomeEmail = true,
  memberNotice = null,
  onNewMemberEmailChange,
  onNewMemberNameChange,
  onNewMemberRoleChange,
  onSendWelcomeEmailChange,
  onDismissMemberNotice,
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
        <AddMemberForm
          emailConfigured={emailConfigured}
          newMemberEmail={newMemberEmail}
          newMemberName={newMemberName}
          newMemberRole={newMemberRole}
          sendWelcomeEmail={sendWelcomeEmail}
          busyKey={busyKey}
          onNewMemberEmailChange={onNewMemberEmailChange}
          onNewMemberNameChange={onNewMemberNameChange}
          onNewMemberRoleChange={onNewMemberRoleChange}
          onSendWelcomeEmailChange={onSendWelcomeEmailChange}
          onCreateUser={onCreateUser}
        />
      )}
    {memberNotice && (
      <output
        className={cx(
          wikiPanelStyles,
          `wiki-status-banner ${memberNotice.tone === 'success' ? 'is-success' : 'is-warning'}`
        )}
        aria-live="polite"
      >
        <p>{memberNotice.message}</p>
        {onDismissMemberNotice && (
          <div className={cx(wikiPanelStyles, 'wiki-inline-actions')}>
            <button
              type="button"
              className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
              onClick={onDismissMemberNotice}
            >
              Dismiss
            </button>
          </div>
        )}
      </output>
    )}
    {users.length === 0 ? (
      <p className={cx(controlStyles, 'empty-ring-note')}>No enrolled members found.</p>
    ) : (
      <AdminTableRegion labelledBy="admin-members-heading">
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
          {users.map((user) => (
            <MemberTableRow
              key={user.email}
              user={user}
              adminCount={adminCount}
              currentAdminEmail={currentAdminEmail}
              busyKey={busyKey}
              pendingConfirm={pendingConfirm}
              onSetPendingConfirm={onSetPendingConfirm}
              onToggleRole={onToggleRole}
              onUpdateRole={onUpdateRole}
            />
          ))}
        </tbody>
      </AdminTableRegion>
    )}
  </section>
);
