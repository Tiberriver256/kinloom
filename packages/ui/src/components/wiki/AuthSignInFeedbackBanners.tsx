import type React from 'react';
import { cx, joinClasses } from '../../lib/cx.js';
import type { AuthFeedback } from './authErrorCopy.js';
import wikiAuthStyles from './WikiAuth.module.css';
import wikiChromeStyles from './WikiChrome.module.css';
import wikiPanelStyles from './WikiPanels.module.css';

export interface AuthSignInFeedbackBannersProps {
  inviteLabel?: string | undefined;
  activeFeedback: AuthFeedback | null;
  sentTo: string | null;
  hasMagicLink: boolean;
  canSignInWithGoogle: boolean;
  googleSwitchAccountUrl: string | null;
  feedbackRef: React.RefObject<HTMLDivElement | null>;
  onClearFeedback: () => void;
}

export const AuthSignInFeedbackBanners: React.FC<AuthSignInFeedbackBannersProps> = ({
  inviteLabel,
  activeFeedback,
  sentTo,
  hasMagicLink,
  canSignInWithGoogle,
  googleSwitchAccountUrl,
  feedbackRef,
  onClearFeedback,
}) => {
  const showInviteIntro = Boolean(inviteLabel && !activeFeedback && !sentTo);
  const showReadOnlyNotice = Boolean(!hasMagicLink && !canSignInWithGoogle && !activeFeedback);

  return (
    <>
      {showInviteIntro && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-info')}>
          <p>
            Invited via <strong>{inviteLabel}</strong>.{' '}
            {canSignInWithGoogle
              ? 'Sign in with your email or Google to add stories, photos, and updates.'
              : 'Enter your email below to receive a one-click sign-in link and add stories, photos, and updates.'}
          </p>
        </div>
      )}

      {activeFeedback && (
        <div
          ref={feedbackRef}
          tabIndex={-1}
          className={joinClasses(
            cx(wikiPanelStyles, `wiki-status-banner is-${activeFeedback.tone}`),
            cx(wikiAuthStyles, 'wiki-auth-feedback')
          )}
          role={activeFeedback.tone === 'info' ? 'status' : 'alert'}
          aria-live={activeFeedback.tone === 'info' ? 'polite' : 'assertive'}
        >
          <p className={cx(wikiAuthStyles, 'wiki-auth-feedback-title')}>
            <strong>{activeFeedback.title}</strong>
          </p>
          <p>{activeFeedback.detail}</p>
          {activeFeedback.hint && (
            <p className={cx(wikiAuthStyles, 'wiki-auth-feedback-hint')}>{activeFeedback.hint}</p>
          )}
          {activeFeedback.showSwitchGoogleAccount && googleSwitchAccountUrl && (
            <div className={cx(wikiAuthStyles, 'wiki-auth-feedback-actions')}>
              <a
                href={googleSwitchAccountUrl}
                className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-full')}
                onClick={onClearFeedback}
              >
                Try a different Google account
              </a>
            </div>
          )}
        </div>
      )}

      {showReadOnlyNotice && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-info')} role="status">
          <p>
            Sign-in is not enabled on this read-only archive preview. Administrator and family editor sign-in
            is available on self-hosted Kinloom archives.
          </p>
        </div>
      )}
    </>
  );
};
