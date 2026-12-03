import type { InviteRecord } from '@kinloom/core';
import type React from 'react';
import { EmptyStateNotice } from '../../components/Atoms.js';
import { canUseNativeShare, triggerNativeShare } from '../../components/shareHelpers.js';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiFormStyles from '../../components/wiki/WikiForms.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { cx, joinClasses } from '../../lib/cx.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import navStyles from './AdminNavShell.module.css';
import {
  type AdminConfirmState,
  buildInviteUrl,
  formatTabularIsoDate,
  middleTruncateIdentifier,
} from './adminHelpers.js';

export interface InvitesSectionProps {
  readonly invites: readonly InviteRecord[];
  readonly inviteLabel: string;
  readonly inviteDays: string;
  readonly createdInviteUrl: string | null;
  readonly busyKey: string | null;
  readonly copiedKey: string | null;
  readonly pendingConfirm: AdminConfirmState | null;
  readonly onInviteLabelChange: (value: string) => void;
  readonly onInviteDaysChange: (value: string) => void;
  readonly onCreateInvite: (event: React.FormEvent) => Promise<void>;
  readonly onDismissCreatedInvite: () => void;
  readonly onCopyText: (key: string, text: string) => void;
  readonly onSetPendingConfirm: (next: AdminConfirmState | null) => void;
  readonly onRevokeInvite: (token: string) => Promise<void>;
}

const CopyStateIcon: React.FC<{ readonly copied: boolean }> = ({ copied }) =>
  copied ? (
    <svg
      className={cx(navStyles, 'admin-copy-icon')}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      aria-hidden="true"
    >
      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ) : (
    <svg
      className={cx(navStyles, 'admin-copy-icon')}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M10.5 5.5V3.5A1 1 0 0 0 9.5 2.5h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
    </svg>
  );

export const InvitesSection: React.FC<InvitesSectionProps> = ({
  invites,
  inviteLabel,
  inviteDays,
  createdInviteUrl,
  busyKey,
  copiedKey,
  pendingConfirm,
  onInviteLabelChange,
  onInviteDaysChange,
  onCreateInvite,
  onDismissCreatedInvite,
  onCopyText,
  onSetPendingConfirm,
  onRevokeInvite,
}) => (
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
        <span className={cx(wikiFormStyles, 'wiki-field-label')}>Expires (days)</span>
        <input
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          spellCheck={false}
          autoComplete="off"
          className={joinClasses(cx(wikiFormStyles, 'wiki-input'), cx(navStyles, 'admin-num-input'))}
          aria-label="Expires in days"
          value={inviteDays}
          onChange={(e) => {
            onInviteDaysChange(e.target.value);
          }}
        />
      </label>
      <button
        type="submit"
        className={cx(wikiChromeStyles, 'wiki-btn-primary wiki-btn-sm')}
        disabled={!inviteLabel.trim() || busyKey !== null}
      >
        {busyKey === 'create_invite' ? 'Creating…' : 'Generate Invite Link'}
      </button>
    </form>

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
          body="Create a revocable read-only invite link above to share this archive safely with relatives. Invitees can browse immediately and optionally sign in to contribute edits."
        />
      </div>
    ) : (
      <div
        // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard-scrollable responsive table region per WCAG
        tabIndex={0}
        role="region"
        aria-labelledby="admin-invites-heading"
        className={cx(navStyles, 'admin-table-wrap')}
      >
        <table className={cx(navStyles, 'admin-table')}>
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
            {invites.map((inv) => {
              const confirmingRevoke =
                pendingConfirm?.kind === 'revoke_invite' && pendingConfirm.token === inv.token;
              const isRowBusy = busyKey === `revoke_invite:${inv.token}`;
              const copyId = `invite:${inv.token}`;
              const isCopied = copiedKey === copyId;
              return (
                <tr
                  key={inv.token}
                  className={joinClasses(
                    cx(wikiPanelStyles, 'wiki-admin-row'),
                    cx(navStyles, 'admin-table-row')
                  )}
                >
                  <td className={cx(navStyles, 'admin-primary-cell')}>
                    <span className={cx(navStyles, 'admin-primary-name')}>{inv.label}</span>
                    <span className={cx(navStyles, 'admin-cell-sub')} translate="no" title={inv.token}>
                      {middleTruncateIdentifier(inv.token, 10, 6)}
                    </span>
                  </td>
                  <td>
                    {inv.revoked_at ? (
                      <span
                        className={joinClasses(
                          cx(wikiChromeStyles, 'wiki-badge wiki-badge-conflict'),
                          cx(navStyles, 'admin-nowrap-chip')
                        )}
                      >
                        Revoked
                      </span>
                    ) : (
                      <span
                        className={joinClasses(
                          cx(wikiChromeStyles, 'wiki-badge wiki-badge-cited'),
                          cx(navStyles, 'admin-nowrap-chip')
                        )}
                      >
                        Active
                      </span>
                    )}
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
                    {!inv.revoked_at &&
                      (confirmingRevoke ? (
                        <div className={cx(navStyles, 'admin-confirm-stack')}>
                          <span className={cx(navStyles, 'admin-confirm-consequence')}>
                            Immediately blocks archive access for anyone using this invite link.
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
                                void onRevokeInvite(inv.token);
                              }}
                            >
                              Confirm Revoke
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
                        <div className={cx(navStyles, 'admin-action-cluster')}>
                          {canUseNativeShare() && (
                            <button
                              type="button"
                              className={cx(wikiChromeStyles, 'wiki-btn-primary wiki-btn-sm')}
                              onClick={() => {
                                void triggerNativeShare({
                                  title: inv.label,
                                  url: buildInviteUrl(inv.token),
                                });
                              }}
                            >
                              Share
                            </button>
                          )}
                          <button
                            type="button"
                            className={joinClasses(
                              cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm'),
                              cx(navStyles, 'admin-copy-btn')
                            )}
                            onClick={() => {
                              onCopyText(copyId, buildInviteUrl(inv.token));
                            }}
                          >
                            <CopyStateIcon copied={isCopied} />
                            <span>{isCopied ? 'Copied' : 'Copy Link'}</span>
                          </button>
                          <button
                            type="button"
                            className={joinClasses(
                              cx(controlStyles, 'pill-btn'),
                              cx(wikiFormStyles, 'wiki-danger-btn')
                            )}
                            disabled={busyKey !== null}
                            onClick={() => {
                              onSetPendingConfirm({ kind: 'revoke_invite', token: inv.token });
                            }}
                          >
                            {isRowBusy ? 'Revoking…' : 'Revoke'}
                          </button>
                        </div>
                      ))}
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
