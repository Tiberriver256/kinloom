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
  isSelfHostedArchive?: boolean | undefined;
  googleSwitchAccountUrl: string | null;
  feedbackRef: React.RefObject<HTMLDivElement | null>;
  onClearFeedback: () => void;
}

function resolveInviteIntroCopy(hasMagicLink: boolean, canSignInWithGoogle: boolean): string {
  if (hasMagicLink && canSignInWithGoogle) {
    return 'Sign in with email or Google to enroll as an editor (existing members keep their current role).';
  }
  if (canSignInWithGoogle) {
    return 'Sign in with Google to enroll as an editor (existing members keep their current role).';
  }
  if (hasMagicLink) {
    return 'Enter your email below to receive a one-time sign-in link and enroll as an editor (existing members keep their current role).';
  }
  return 'Ask an archive administrator to configure email or Google sign-in if you need a family editor account.';
}

export const AuthSignInFeedbackBanners: React.FC<AuthSignInFeedbackBannersProps> = ({
  inviteLabel,
  activeFeedback,
  sentTo,
  hasMagicLink,
  canSignInWithGoogle,
  isSelfHostedArchive = false,
  googleSwitchAccountUrl,
  feedbackRef,
  onClearFeedback,
}) => {
  const showInviteIntro = Boolean(inviteLabel && !activeFeedback && !sentTo);
  const showNoProviderNotice = Boolean(!hasMagicLink && !canSignInWithGoogle && !activeFeedback);
  const inviteIntroCopy = resolveInviteIntroCopy(hasMagicLink, canSignInWithGoogle);

  return (
    <>
      {showInviteIntro && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-info')}>
          <p>
            Invited via <strong>{inviteLabel}</strong>. {inviteIntroCopy}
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

      {showNoProviderNotice && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-info')} role="status">
          <p>
            {isSelfHostedArchive
              ? 'Use a family invite link if you have one, or ask an archive administrator to configure email or Google sign-in.'
              : 'Sign-in is not enabled on this read-only archive preview. Administrator and family editor sign-in is available on self-hosted Kinloom archives.'}
          </p>
        </div>
      )}
    </>
  );
};
