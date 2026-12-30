import { evaluateInviteStatus, type InviteRecord } from '@kinloom/core';
import type React from 'react';
import { useState } from 'react';
import { EmptyStateNotice } from '../../components/Atoms.js';
import { canUseNativeShare, triggerNativeShare } from '../../components/shareHelpers.js';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiFormStyles from '../../components/wiki/WikiForms.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { cx, joinClasses } from '../../lib/cx.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import {
  AdminConfirmStack,
  AdminTableRegion,
  CopyStateIcon,
  RevocableStatusBadge,
} from './AdminAccessPrimitives.js';
import navStyles from './AdminNavShell.module.css';
import {
  type AdminConfirmState,
  buildInviteUrl,
  formatTabularIsoDate,
  middleTruncateIdentifier,
} from './adminHelpers.js';
import type { AdminEmailNotice } from './useAdminAccessData.js';

export interface InvitesSectionProps {
  readonly invites: readonly InviteRecord[];
  readonly baseUrl?: string | undefined;
  readonly inviteLabel: string;
  readonly inviteDays: string;
  readonly inviteRecipientEmail?: string | undefined;
  readonly createdInviteUrl: string | null;
  readonly inviteNotice?: AdminEmailNotice | null | undefined;
  readonly emailConfigured?: boolean | undefined;
  readonly busyKey: string | null;
  readonly copiedKey: string | null;
  readonly pendingConfirm: AdminConfirmState | null;
  readonly onInviteLabelChange: (value: string) => void;
  readonly onInviteDaysChange: (value: string) => void;
  readonly onInviteRecipientEmailChange?: ((value: string) => void) | undefined;
  readonly onCreateInvite: (event: React.FormEvent) => Promise<void>;
  readonly onSendInviteEmail?:
    | ((token: string, recipientEmail: string, personalNote?: string) => Promise<boolean>)
    | undefined;
  readonly onDismissCreatedInvite: () => void;
  readonly onDismissInviteNotice?: (() => void) | undefined;
  readonly onCopyText: (key: string, text: string) => void;
  readonly onSetPendingConfirm: (next: AdminConfirmState | null) => void;
  readonly onRevokeInvite: (token: string) => Promise<void>;
}

const InviteRowEmailForm: React.FC<{
  readonly recipientEmail: string;
  readonly personalNote: string;
  readonly isSending: boolean;
  readonly disabled: boolean;
  readonly onRecipientEmailChange: (value: string) => void;
  readonly onPersonalNoteChange: (value: string) => void;
  readonly onSubmit: (event: React.FormEvent) => void;
  readonly onCancel: () => void;
}> = ({
  recipientEmail,
  personalNote,
  isSending,
  disabled,
  onRecipientEmailChange,
  onPersonalNoteChange,
  onSubmit,
  onCancel,
}) => (
  <form className={cx(navStyles, 'admin-inline-email-form')} onSubmit={onSubmit}>
    <label className={cx(wikiFormStyles, 'wiki-field')}>
      <span className={cx(wikiFormStyles, 'wiki-field-label')}>Recipient email</span>
      <input
        type="email"
        required
        className={cx(wikiFormStyles, 'wiki-input')}
        placeholder="relative@example.com"
        value={recipientEmail}
        onChange={(event) => {
          onRecipientEmailChange(event.target.value);
        }}
      />
    </label>
    <label className={cx(wikiFormStyles, 'wiki-field')}>
      <span className={cx(wikiFormStyles, 'wiki-field-label')}>Personal note (optional)</span>
      <input
        type="text"
        maxLength={1000}
        className={cx(wikiFormStyles, 'wiki-input')}
        placeholder="Add a short greeting…"
        value={personalNote}
        onChange={(event) => {
          onPersonalNoteChange(event.target.value);
        }}
      />
    </label>
    <div className={cx(navStyles, 'admin-inline-email-actions')}>
      <button
        type="button"
        className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
        disabled={disabled}
        onClick={onCancel}
      >
        Cancel
      </button>
      <button
        type="submit"
        className={cx(wikiChromeStyles, 'wiki-btn-primary wiki-btn-sm')}
        disabled={!recipientEmail.trim() || disabled}
      >
        {isSending ? 'Sending…' : 'Send Invite Email'}
      </button>
    </div>
  </form>
);

const InviteRowActionButtons: React.FC<{
  readonly inv: InviteRecord;
  readonly baseUrl?: string | undefined;
  readonly isExpired: boolean;
  readonly canSendEmail: boolean;
  readonly isCopied: boolean;
  readonly isRowBusy: boolean;
  readonly busy: boolean;
  readonly onOpenRowEmail: (token: string) => void;
  readonly onCopyText: (key: string, text: string) => void;
  readonly onSetPendingConfirm: (next: AdminConfirmState | null) => void;
}> = ({
  inv,
  baseUrl,
  isExpired,
  canSendEmail,
  isCopied,
  isRowBusy,
  busy,
  onOpenRowEmail,
  onCopyText,
  onSetPendingConfirm,
}) => (
  <div className={cx(navStyles, 'admin-action-cluster')}>
    {!isExpired && canUseNativeShare() && (
      <button
        type="button"
        className={cx(wikiChromeStyles, 'wiki-btn-primary wiki-btn-sm')}
        onClick={() => {
          void triggerNativeShare({
            title: inv.label,
            url: buildInviteUrl(inv.token, baseUrl),
          });
        }}
      >
        Share
      </button>
    )}
    {canSendEmail && (
      <button
        type="button"
        className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
        disabled={busy}
        onClick={() => {
          onOpenRowEmail(inv.token);
        }}
      >
        Email Link…
      </button>
    )}
    {!isExpired && (
      <button
        type="button"
        className={joinClasses(
          cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm'),
          cx(navStyles, 'admin-copy-btn')
        )}
        onClick={() => {
          onCopyText(`invite:${inv.token}`, buildInviteUrl(inv.token, baseUrl));
        }}
      >
        <CopyStateIcon copied={isCopied} />
        <span>{isCopied ? 'Copied' : 'Copy Link'}</span>
      </button>
    )}
    <button
      type="button"
      className={joinClasses(cx(controlStyles, 'pill-btn'), cx(wikiFormStyles, 'wiki-danger-btn'))}
      disabled={busy}
      onClick={() => {
        onSetPendingConfirm({ kind: 'revoke_invite', token: inv.token });
      }}
    >
      {isRowBusy ? 'Revoking…' : 'Revoke'}
    </button>
  </div>
);

const InviteTableRow: React.FC<{
  readonly inv: InviteRecord;
  readonly baseUrl?: string | undefined;
  readonly emailConfigured: boolean;
  readonly busyKey: string | null;
  readonly copiedKey: string | null;
  readonly pendingConfirm: AdminConfirmState | null;
  readonly emailingToken: string | null;
  readonly rowRecipientEmail: string;
  readonly rowPersonalNote: string;
  readonly onOpenRowEmail: (token: string) => void;
  readonly onCloseRowEmail: () => void;
  readonly onRowRecipientEmailChange: (value: string) => void;
  readonly onRowPersonalNoteChange: (value: string) => void;
  readonly onSubmitRowEmail: (event: React.FormEvent, token: string) => Promise<void>;
  readonly onSendInviteEmail?:
    | ((token: string, recipientEmail: string, personalNote?: string) => Promise<boolean>)
    | undefined;
  readonly onCopyText: (key: string, text: string) => void;
  readonly onSetPendingConfirm: (next: AdminConfirmState | null) => void;
  readonly onRevokeInvite: (token: string) => Promise<void>;
}> = ({
  inv,
  baseUrl,
  emailConfigured,
  busyKey,
  copiedKey,
  pendingConfirm,
  emailingToken,
  rowRecipientEmail,
  rowPersonalNote,
  onOpenRowEmail,
  onCloseRowEmail,
  onRowRecipientEmailChange,
  onRowPersonalNoteChange,
  onSubmitRowEmail,
  onSendInviteEmail,
  onCopyText,
  onSetPendingConfirm,
  onRevokeInvite,
}) => {
  const confirmingRevoke = pendingConfirm?.kind === 'revoke_invite' && pendingConfirm.token === inv.token;
  const isRowBusy = busyKey === `revoke_invite:${inv.token}`;
  const isSendingRow = busyKey === `send_invite:${inv.token}`;
  const isEmailingRow = emailingToken === inv.token;
  const inviteStatus = evaluateInviteStatus(inv, new Date().toISOString());
  const isRevoked = inviteStatus === 'revoked';
  const isExpired = inviteStatus === 'expired';
  const canSendEmail = Boolean(emailConfigured && onSendInviteEmail && inviteStatus === 'active');
  const isCopied = copiedKey === `invite:${inv.token}`;

  return (
    <tr className={joinClasses(cx(wikiPanelStyles, 'wiki-admin-row'), cx(navStyles, 'admin-table-row'))}>
      <td className={cx(navStyles, 'admin-primary-cell')}>
        <span className={cx(navStyles, 'admin-primary-name')}>{inv.label}</span>
        <span className={cx(navStyles, 'admin-cell-sub')} translate="no" title={inv.token}>
          {middleTruncateIdentifier(inv.token, 10, 6)}
        </span>
      </td>
      <td>
        <RevocableStatusBadge revoked={isRevoked} expired={isExpired} />
      </td>
      <td data-label="Uses" className={cx(navStyles, 'is-num')} translate="no">
        {inv.uses.toLocaleString('en-US')}
      </td>
      <td data-label="Expires" className={cx(navStyles, 'admin-date-cell')} translate="no">
        {inv.expires_at ? (
          <time dateTime={inv.expires_at} title={inv.expires_at}>
            {formatTabularIsoDate(inv.expires_at, false)}
          </time>
        ) : (
          'No expiry'
        )}
      </td>
      <td className={cx(navStyles, 'is-actions')}>
        {!isRevoked &&
          (confirmingRevoke ? (
            <AdminConfirmStack
              consequence="Immediately blocks new uses and active guest sessions for this link. Relatives who already created an editor account through it keep access until you change their role in Enrolled Family Members."
              confirmLabel="Confirm Revoke"
              disabled={busyKey !== null}
              onConfirm={() => {
                void onRevokeInvite(inv.token);
              }}
              onCancel={() => {
                onSetPendingConfirm(null);
              }}
            />
          ) : isEmailingRow && canSendEmail ? (
            <InviteRowEmailForm
              recipientEmail={rowRecipientEmail}
              personalNote={rowPersonalNote}
              isSending={isSendingRow}
              disabled={busyKey !== null}
              onRecipientEmailChange={onRowRecipientEmailChange}
              onPersonalNoteChange={onRowPersonalNoteChange}
              onSubmit={(event) => {
                void onSubmitRowEmail(event, inv.token);
              }}
              onCancel={onCloseRowEmail}
            />
          ) : (
            <InviteRowActionButtons
              inv={inv}
              baseUrl={baseUrl}
              isExpired={isExpired}
              canSendEmail={canSendEmail}
              isCopied={isCopied}
              isRowBusy={isRowBusy}
              busy={busyKey !== null}
              onOpenRowEmail={onOpenRowEmail}
              onCopyText={onCopyText}
              onSetPendingConfirm={onSetPendingConfirm}
            />
          ))}
      </td>
    </tr>
  );
};

export const InvitesSection: React.FC<InvitesSectionProps> = ({
  invites,
  baseUrl,
  inviteLabel,
  inviteDays,
  inviteRecipientEmail = '',
  createdInviteUrl,
  inviteNotice = null,
  emailConfigured = false,
  busyKey,
  copiedKey,
  pendingConfirm,
  onInviteLabelChange,
  onInviteDaysChange,
  onInviteRecipientEmailChange,
  onCreateInvite,
  onSendInviteEmail,
  onDismissCreatedInvite,
  onDismissInviteNotice,
  onCopyText,
  onSetPendingConfirm,
  onRevokeInvite,
}) => {
  const [emailingToken, setEmailingToken] = useState<string | null>(null);
  const [rowRecipientEmail, setRowRecipientEmail] = useState('');
  const [rowPersonalNote, setRowPersonalNote] = useState('');

  const handleOpenRowEmail = (token: string): void => {
    setEmailingToken(token);
    setRowRecipientEmail('');
    setRowPersonalNote('');
  };

  const handleCloseRowEmail = (): void => {
    setEmailingToken(null);
    setRowRecipientEmail('');
    setRowPersonalNote('');
  };

  const handleSubmitRowEmail = async (event: React.FormEvent, token: string): Promise<void> => {
    event.preventDefault();
    if (!onSendInviteEmail || !rowRecipientEmail.trim()) {
      return;
    }
    const ok = await onSendInviteEmail(token, rowRecipientEmail.trim(), rowPersonalNote.trim() || undefined);
    if (ok) {
      handleCloseRowEmail();
    }
  };

  return (
    <section
      id="invites"
      className={joinClasses(cx(layoutStyles, 'place-map-box'), cx(navStyles, 'admin-anchor-section'))}
      aria-labelledby="admin-invites-heading"
    >
      <h2 id="admin-invites-heading" className={cx(wikiPanelStyles, 'wiki-section-title')}>
        Family Invite Links
      </h2>
      <form
        className={cx(wikiFormStyles, 'wiki-inline-form')}
        onSubmit={(e) => {
          void onCreateInvite(e);
        }}
      >
        <label className={cx(wikiFormStyles, 'wiki-field wiki-inline-field-grow')}>
          <span className={cx(wikiFormStyles, 'wiki-field-label')}>Invite label</span>
          <input
            type="text"
            className={joinClasses(cx(wikiFormStyles, 'wiki-input'), cx(navStyles, 'admin-mobile-input'))}
            placeholder="e.g., Reunion cousins"
            value={inviteLabel}
            onChange={(e) => {
              onInviteLabelChange(e.target.value);
            }}
          />
        </label>
        <label className={cx(wikiFormStyles, 'wiki-field wiki-inline-field-days')}>
          <span className={cx(wikiFormStyles, 'wiki-field-label')}>
            Expires in days (blank = never expires, max 3650)
          </span>
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            spellCheck={false}
            autoComplete="off"
            className={joinClasses(cx(wikiFormStyles, 'wiki-input'), cx(navStyles, 'admin-num-input'))}
            value={inviteDays}
            onChange={(e) => {
              onInviteDaysChange(e.target.value);
            }}
          />
        </label>
        {emailConfigured && onInviteRecipientEmailChange && (
          <label className={cx(wikiFormStyles, 'wiki-field wiki-inline-field-grow')}>
            <span className={cx(wikiFormStyles, 'wiki-field-label')}>Recipient email (optional)</span>
            <input
              type="email"
              className={joinClasses(cx(wikiFormStyles, 'wiki-input'), cx(navStyles, 'admin-mobile-input'))}
              placeholder="relative@example.com"
              value={inviteRecipientEmail}
              onChange={(e) => {
                onInviteRecipientEmailChange(e.target.value);
              }}
            />
          </label>
        )}
        <button
          type="submit"
          className={cx(wikiChromeStyles, 'wiki-btn-primary wiki-btn-sm')}
          disabled={!inviteLabel.trim() || busyKey !== null}
        >
          {busyKey === 'create_invite'
            ? 'Creating…'
            : emailConfigured && inviteRecipientEmail.trim()
              ? 'Create & Email Invite'
              : 'Create Invite Link'}
        </button>
      </form>

      {inviteNotice && (
        <output
          className={cx(
            wikiPanelStyles,
            `wiki-status-banner ${inviteNotice.tone === 'success' ? 'is-success' : 'is-warning'}`
          )}
          aria-live="polite"
        >
          <p>{inviteNotice.message}</p>
          {onDismissInviteNotice && (
            <div className={cx(wikiPanelStyles, 'wiki-inline-actions')}>
              <button
                type="button"
                className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
                onClick={onDismissInviteNotice}
              >
                Dismiss
              </button>
            </div>
          )}
        </output>
      )}

      {createdInviteUrl && (
        <output className={cx(wikiPanelStyles, 'wiki-status-banner is-success')} aria-live="polite">
          <p>
            <strong>New invite link:</strong>{' '}
            <code translate="no" title={createdInviteUrl}>
              {middleTruncateIdentifier(createdInviteUrl, 36, 14)}
            </code>
          </p>
          <div className={cx(wikiPanelStyles, 'wiki-inline-actions')} style={{ marginTop: 4 }}>
            <button
              type="button"
              className={joinClasses(
                cx(wikiChromeStyles, 'wiki-btn-primary wiki-btn-sm'),
                cx(navStyles, 'admin-copy-btn')
              )}
              onClick={() => {
                onCopyText('created_invite', createdInviteUrl);
              }}
            >
              <CopyStateIcon copied={copiedKey === 'created_invite'} />
              <span>{copiedKey === 'created_invite' ? 'Copied' : 'Copy Invite Link'}</span>
            </button>
            <button
              type="button"
              className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
              onClick={onDismissCreatedInvite}
            >
              Dismiss
            </button>
          </div>
        </output>
      )}

      {invites.length === 0 ? (
        <div style={{ marginTop: 12 }}>
          <EmptyStateNotice
            role="note"
            eyebrow="Family Access"
            title="No family invite links yet"
            body="Create a reusable family invite link above. Anyone with an active link can browse the archive as a read-only guest, or sign in with Google or email to enroll permanently as an editor."
          />
        </div>
      ) : (
        <AdminTableRegion labelledBy="admin-invites-heading">
          <thead>
            <tr>
              <th scope="col">Invite</th>
              <th scope="col">Status</th>
              <th scope="col" className={cx(navStyles, 'is-num')}>
                Uses
              </th>
              <th scope="col">Expires</th>
              <th scope="col" className={cx(navStyles, 'is-actions')}>
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            {invites.map((inv) => (
              <InviteTableRow
                key={inv.token}
                inv={inv}
                baseUrl={baseUrl}
                emailConfigured={emailConfigured}
                busyKey={busyKey}
                copiedKey={copiedKey}
                pendingConfirm={pendingConfirm}
                emailingToken={emailingToken}
                rowRecipientEmail={rowRecipientEmail}
                rowPersonalNote={rowPersonalNote}
                onOpenRowEmail={handleOpenRowEmail}
                onCloseRowEmail={handleCloseRowEmail}
                onRowRecipientEmailChange={setRowRecipientEmail}
                onRowPersonalNoteChange={setRowPersonalNote}
                onSubmitRowEmail={handleSubmitRowEmail}
                onSendInviteEmail={onSendInviteEmail}
                onCopyText={onCopyText}
                onSetPendingConfirm={onSetPendingConfirm}
                onRevokeInvite={onRevokeInvite}
              />
            ))}
          </tbody>
        </AdminTableRegion>
      )}
    </section>
  );
};
