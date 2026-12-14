import type { AgentTokenScope, CreatedAgentTokenResponse, PublicAgentTokenRecord } from '@kinloom/core';
import type React from 'react';
import { EmptyStateNotice } from '../../components/Atoms.js';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiFormStyles from '../../components/wiki/WikiForms.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { ADMIN_SECTION_HEADINGS } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import navStyles from './AdminNavShell.module.css';
import {
  type AdminConfirmState,
  formatTabularIsoDate,
  formatTokenScopeLabel,
  middleTruncateIdentifier,
} from './adminHelpers.js';

export interface AgentTokensSectionProps {
  readonly tokens: readonly PublicAgentTokenRecord[];
  readonly tokenLabel: string;
  readonly tokenScope: AgentTokenScope;
  readonly revealedSecret: CreatedAgentTokenResponse | null;
  readonly copiedSecret: boolean;
  readonly copiedKey?: string | null;
  readonly busyKey: string | null;
  readonly pendingConfirm: AdminConfirmState | null;
  readonly onTokenLabelChange: (value: string) => void;
  readonly onTokenScopeChange: (value: AgentTokenScope) => void;
  readonly onCreateToken: (event: React.FormEvent) => Promise<void>;
  readonly onCopySecret: () => void;
  readonly onCopyText?: (key: string, text: string) => void;
  readonly onDismissSecret: () => void;
  readonly onSetPendingConfirm: (next: AdminConfirmState | null) => void;
  readonly onRevokeToken: (tokenId: string) => Promise<void>;
}

export const AgentTokensSection: React.FC<AgentTokensSectionProps> = ({
  tokens,
  tokenLabel,
  tokenScope,
  revealedSecret,
  copiedSecret,
  copiedKey,
  busyKey,
  pendingConfirm,
  onTokenLabelChange,
  onTokenScopeChange,
  onCreateToken,
  onCopySecret,
  onCopyText,
  onDismissSecret,
  onSetPendingConfirm,
  onRevokeToken,
}) => (
  <section
    id="agent-tokens"
    className={joinClasses(cx(layoutStyles, 'place-map-box'), cx(navStyles, 'admin-anchor-section'))}
    aria-labelledby="admin-tokens-heading"
  >
    <h2 id="admin-tokens-heading" className={cx(wikiPanelStyles, 'wiki-section-title')}>
      {ADMIN_SECTION_HEADINGS.agentTokens}
    </h2>
    <form
      className={cx(wikiFormStyles, 'wiki-inline-form')}
      onSubmit={(e) => {
        void onCreateToken(e);
      }}
    >
      <label className={cx(wikiFormStyles, 'wiki-field wiki-inline-field-grow')}>
        <span className={cx(wikiFormStyles, 'wiki-field-label')}>Token label</span>
        <input
          type="text"
          spellCheck={false}
          className={joinClasses(cx(wikiFormStyles, 'wiki-input'), cx(navStyles, 'admin-mobile-input'))}
          placeholder="e.g., Research CLI or Nightly Backup"
          value={tokenLabel}
          onChange={(e) => {
            onTokenLabelChange(e.target.value);
          }}
        />
      </label>
      <label className={cx(wikiFormStyles, 'wiki-field wiki-inline-field-scope')}>
        <span className={cx(wikiFormStyles, 'wiki-field-label')}>Permission scope</span>
        <select
          className={joinClasses(cx(wikiFormStyles, 'wiki-input'), cx(navStyles, 'admin-mobile-input'))}
          value={tokenScope}
          onChange={(e) => {
            onTokenScopeChange(e.target.value as AgentTokenScope);
          }}
        >
          <option value="write_batch">Research assistant updates</option>
          <option value="read_backup">Read-only archive backup</option>
        </select>
      </label>
      <button
        type="submit"
        className={cx(wikiChromeStyles, 'wiki-btn-primary wiki-btn-sm')}
        disabled={!tokenLabel.trim() || busyKey !== null}
      >
        {busyKey === 'create_token' ? 'Creating…' : 'Create Token'}
      </button>
    </form>

    {revealedSecret && (
      <div className={cx(wikiPanelStyles, 'wiki-status-banner is-warning')} role="alert">
        <div>
          <strong>Copy this secret now — we will not show it again:</strong>
          <div style={{ marginTop: 6 }}>
            <code className={cx(wikiPanelStyles, 'wiki-secret-box')} translate="no">
              {revealedSecret.plaintext_secret}
            </code>
          </div>
        </div>
        <div className={cx(wikiPanelStyles, 'wiki-inline-actions')} style={{ marginTop: 8 }}>
          <button
            type="button"
            className={joinClasses(
              cx(wikiChromeStyles, 'wiki-btn-primary wiki-btn-sm'),
              cx(navStyles, 'admin-copy-btn')
            )}
            onClick={onCopySecret}
          >
            <svg
              className={cx(navStyles, 'admin-copy-icon')}
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth={copiedSecret ? '1.8' : '1.5'}
              aria-hidden="true"
            >
              {copiedSecret ? (
                <path d="M3.5 8.5 6.5 11.5 12.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
              ) : (
                <>
                  <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
                  <path d="M10.5 5.5V3.5A1 1 0 0 0 9.5 2.5h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
                </>
              )}
            </svg>
            <span>{copiedSecret ? 'Copied' : 'Copy Secret'}</span>
          </button>
          <button
            type="button"
            className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
            onClick={onDismissSecret}
          >
            Dismiss
          </button>
        </div>
      </div>
    )}

    {tokens.length === 0 ? (
      <div style={{ marginTop: 12 }}>
        <EmptyStateNotice
          role="note"
          eyebrow="Automation & Backups"
          title="No scoped agent or backup tokens yet"
          body="Use a read-only archive backup key for scheduled exports, or a research assistant key for auditable batch updates."
        />
      </div>
    ) : (
      <div
        // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard-scrollable responsive table region per WCAG
        tabIndex={0}
        role="region"
        aria-labelledby="admin-tokens-heading"
        className={cx(navStyles, 'admin-table-wrap')}
      >
        <table className={cx(navStyles, 'admin-table')}>
          <thead>
            <tr>
              <th scope="col">Token</th>
              <th scope="col">Scope</th>
              <th scope="col">Status</th>
              <th scope="col">Created</th>
              <th scope="col" className={cx(navStyles, 'is-actions')}>
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            {tokens.map((tok) => {
              const confirmingRevoke =
                pendingConfirm?.kind === 'revoke_token' && pendingConfirm.tokenId === tok.token_id;
              const isRowBusy = busyKey === `revoke_token:${tok.token_id}`;
              const copyTokenKey = `token_id:${tok.token_id}`;
              const isIdCopied = copiedKey === copyTokenKey;
              return (
                <tr
                  key={tok.token_id}
                  className={joinClasses(
                    cx(wikiPanelStyles, 'wiki-admin-row'),
                    cx(navStyles, 'admin-table-row')
                  )}
                >
                  <td className={cx(navStyles, 'admin-primary-cell')}>
                    <span className={cx(navStyles, 'admin-primary-name')}>{tok.label}</span>
                    <span className={cx(navStyles, 'admin-cell-sub-row')}>
                      <span
                        className={cx(navStyles, 'admin-cell-sub-inline')}
                        translate="no"
                        title={tok.token_id}
                      >
                        ID: {middleTruncateIdentifier(tok.token_id, 12, 6)}
                      </span>
                      {onCopyText && (
                        <button
                          type="button"
                          className={cx(navStyles, 'admin-id-copy-btn')}
                          aria-label={buildAccessibleName(
                            isIdCopied ? 'Copied' : 'Copy ID',
                            `token ID for ${tok.label}`
                          )}
                          title={tok.token_id}
                          onClick={() => {
                            onCopyText(copyTokenKey, tok.token_id);
                          }}
                        >
                          <span>{isIdCopied ? 'Copied' : 'Copy ID'}</span>
                        </button>
                      )}
                    </span>
                  </td>
                  <td data-label="Scope">
                    <span
                      className={joinClasses(
                        cx(wikiPanelStyles, 'wiki-batch-chip'),
                        cx(navStyles, 'admin-nowrap-chip')
                      )}
                    >
                      {formatTokenScopeLabel(tok.scope)}
                    </span>
                  </td>
                  <td>
                    {tok.revoked_at ? (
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
                  <td data-label="Created" className={cx(navStyles, 'admin-date-cell')} translate="no">
                    <time dateTime={tok.created_at} title={tok.created_at}>
                      {formatTabularIsoDate(tok.created_at, false)}
                    </time>
                  </td>
                  <td className={cx(navStyles, 'is-actions')}>
                    {!tok.revoked_at &&
                      (confirmingRevoke ? (
                        <div className={cx(navStyles, 'admin-confirm-stack')}>
                          <span className={cx(navStyles, 'admin-confirm-consequence')}>
                            Permanently invalidates this token; automated backups or scripts using it will
                            stop.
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
                                void onRevokeToken(tok.token_id);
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
                        <button
                          type="button"
                          className={joinClasses(
                            cx(controlStyles, 'pill-btn'),
                            cx(wikiFormStyles, 'wiki-danger-btn')
                          )}
                          disabled={busyKey !== null}
                          onClick={() => {
                            onSetPendingConfirm({ kind: 'revoke_token', tokenId: tok.token_id });
                          }}
                        >
                          {isRowBusy ? 'Revoking…' : 'Revoke'}
                        </button>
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
