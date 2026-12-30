import type React from 'react';
import { useEffect, useRef } from 'react';
import { cx, joinClasses } from '../../lib/cx.js';
import wikiAuthStyles from './WikiAuth.module.css';
import wikiChromeStyles from './WikiChrome.module.css';
import wikiPanelStyles from './WikiPanels.module.css';

export interface AuthMagicLinkSentPanelProps {
  sentTo: string;
  resendCount: number;
  sending: boolean;
  hasActiveInvite?: boolean | undefined;
  onResendMagicLink: () => void;
  onUseDifferentEmail: () => void;
}

export const AuthMagicLinkSentPanel: React.FC<AuthMagicLinkSentPanelProps> = ({
  sentTo,
  resendCount,
  sending,
  hasActiveInvite = false,
  onResendMagicLink,
  onUseDifferentEmail,
}) => {
  const sentTitleRef = useRef<HTMLParagraphElement | null>(null);

  useEffect(() => {
    sentTitleRef.current?.focus();
  }, []);

  const headingText =
    resendCount > 0
      ? hasActiveInvite
        ? 'Fresh sign-in link sent'
        : 'Check your email for a fresh sign-in link'
      : hasActiveInvite
        ? 'Check your email for your sign-in link'
        : 'Check your email for a sign-in link';

  return (
    <div
      className={joinClasses(
        cx(wikiPanelStyles, 'wiki-status-banner is-success'),
        cx(wikiAuthStyles, 'wiki-auth-sent')
      )}
      role="status"
      aria-live="polite"
    >
      <p ref={sentTitleRef} tabIndex={-1} className={cx(wikiAuthStyles, 'wiki-auth-feedback-title')}>
        <strong>{headingText}</strong>
      </p>
      {hasActiveInvite ? (
        <>
          <p>
            We sent a one-time sign-in link to <strong>{sentTo}</strong> (valid for 15 minutes). Open that
            email, select the link inside, and then select Continue to finish signing in.
          </p>
          <p className={cx(wikiAuthStyles, 'wiki-auth-feedback-hint')}>
            Don’t see it within a minute? Check your spam or junk folder, or select Send another link below.
          </p>
        </>
      ) : (
        <>
          <p>
            If <strong>{sentTo}</strong> is enrolled in this archive, a one-time sign-in link is on its way
            (valid for 15 minutes). Open the link in your email, then select Continue on the confirmation
            page.
          </p>
          <p className={cx(wikiAuthStyles, 'wiki-auth-feedback-hint')}>
            Don’t see it yet? Check your spam folder, try another family email, or open a family invite link
            first.
          </p>
        </>
      )}

      <div className={cx(wikiAuthStyles, 'wiki-auth-sent-actions')}>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
          disabled={sending}
          onClick={onResendMagicLink}
        >
          {sending ? 'Sending link…' : 'Send another link'}
        </button>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'wiki-btn-link')}
          disabled={sending}
          onClick={onUseDifferentEmail}
        >
          Use a different email
        </button>
      </div>
    </div>
  );
};
