import type React from 'react';
import { useId } from 'react';
import { cx } from '../../lib/cx.js';
import styles from '../ShareInviteModal.module.css';

export interface ShareEmailNotice {
  readonly tone: 'success' | 'warning';
  readonly message: string;
}

export interface ShareEmailComposerProps {
  readonly open: boolean;
  readonly includeInvite: boolean;
  readonly recipientEmail: string;
  readonly personalNote: string;
  readonly isSending: boolean;
  readonly disabled: boolean;
  readonly notice: ShareEmailNotice | null;
  readonly onToggle: () => void;
  readonly onRecipientEmailChange: (value: string) => void;
  readonly onPersonalNoteChange: (value: string) => void;
  readonly onSubmit: () => void;
}

const MailIcon: React.FC = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="2" y="3.25" width="12" height="9.5" rx="1.5" />
    <path d="M2.5 4.5L8 8.5L13.5 4.5" />
  </svg>
);

export const ShareEmailComposer: React.FC<ShareEmailComposerProps> = ({
  open,
  includeInvite,
  recipientEmail,
  personalNote,
  isSending,
  disabled,
  notice,
  onToggle,
  onRecipientEmailChange,
  onPersonalNoteChange,
  onSubmit,
}) => {
  const panelId = useId();
  const recipientId = useId();
  const noteId = useId();

  return (
    <div className={cx(styles, 'share-email-section')} data-testid="share-email-section">
      <button
        type="button"
        className={cx(styles, `share-btn-secondary ${open ? 'is-expanded' : ''}`)}
        aria-expanded={open}
        aria-controls={panelId}
        disabled={disabled}
        data-testid="share-send-email-toggle"
        onClick={onToggle}
      >
        <MailIcon />
        <span>{open ? 'Hide Email Form' : includeInvite ? 'Email Invite…' : 'Email Link…'}</span>
      </button>

      {open && (
        <form
          id={panelId}
          className={cx(styles, 'share-email-panel')}
          data-testid="share-email-composer"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit();
          }}
        >
          <div className={cx(styles, 'share-email-field')}>
            <label htmlFor={recipientId} className={cx(styles, 'share-email-label')}>
              Recipient email
            </label>
            <input
              id={recipientId}
              type="email"
              required
              autoComplete="email"
              value={recipientEmail}
              onChange={(e) => onRecipientEmailChange(e.currentTarget.value)}
              placeholder="relative@example.com"
              className={cx(styles, 'share-email-input')}
              disabled={isSending}
              data-testid="share-email-recipient-input"
            />
          </div>

          <div className={cx(styles, 'share-email-field')}>
            <label htmlFor={noteId} className={cx(styles, 'share-email-label')}>
              Personal note (optional)
            </label>
            <textarea
              id={noteId}
              rows={2}
              maxLength={1000}
              value={personalNote}
              onChange={(e) => onPersonalNoteChange(e.currentTarget.value)}
              placeholder="Add a short personal message…"
              className={cx(styles, 'share-email-textarea')}
              disabled={isSending}
              data-testid="share-email-note-input"
            />
          </div>

          <button
            type="submit"
            className={cx(styles, 'share-btn-primary')}
            disabled={isSending || disabled || !recipientEmail.trim()}
            aria-busy={isSending}
            data-testid="share-send-email-submit"
          >
            {isSending
              ? includeInvite
                ? 'Sending Invite Email…'
                : 'Sending Email…'
              : includeInvite
                ? 'Send Invite Email'
                : 'Send Email'}
          </button>
        </form>
      )}

      {notice && (
        <p
          role={notice.tone === 'warning' ? 'alert' : 'status'}
          aria-live="polite"
          className={cx(
            styles,
            notice.tone === 'warning' ? 'share-email-notice-warning' : 'share-email-notice-success'
          )}
          data-testid="share-email-notice"
        >
          {notice.message}
        </p>
      )}
    </div>
  );
};
