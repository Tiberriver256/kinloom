import type React from 'react';
import { useEffect, useState } from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { KinloomFooter, KinloomMark } from '../KinloomFooter.js';
import { StatusAnnouncer } from '../StatusAnnouncer.js';
import { AuthSignInFlow } from './AuthSignInFlow.js';
import { type AuthUrlError, consumeAuthErrorFromWindow, getCleanNextPath } from './authErrorCopy.js';
import {
  buildGuestPreviewUrl,
  defaultStartGuestPreview,
  deriveGateDisplayState,
  type GateDestinationPreviewDisplay,
  resolveInviteRouteContext,
  useInvitePreview,
} from './privateArchiveGateHelpers.js';
import wikiAuthStyles from './WikiAuth.module.css';
import wikiChromeStyles from './WikiChrome.module.css';
import wikiPanelStyles from './WikiPanels.module.css';

export interface PrivateArchiveGateProps {
  onNavigateToInvite?: (invitePath: string) => void;
  inviteToken?: string | undefined;
  inviteNextPath?: string | undefined;
  onStartGuestPreview?: ((guestPreviewUrl: string) => void) | undefined;
}

interface PrivateArchiveGateBodyProps {
  inviteLoading: boolean;
  leadCopy: string;
  destinationPreview: GateDestinationPreviewDisplay | null;
  urlError: AuthUrlError | null;
  isActiveInvite: boolean;
  hasAnySignInProvider: boolean;
  resolvedInviteToken: string | null;
  resolvedNextPath: string | undefined;
  guestButtonLabel: string;
  guestCaption: string;
  onNavigateToInvite?: ((invitePath: string) => void) | undefined;
  onGuestPreview: (token: string) => void;
}

const PrivateArchiveGateBody: React.FC<PrivateArchiveGateBodyProps> = ({
  inviteLoading,
  leadCopy,
  destinationPreview,
  urlError,
  isActiveInvite,
  hasAnySignInProvider,
  resolvedInviteToken,
  resolvedNextPath,
  guestButtonLabel,
  guestCaption,
  onNavigateToInvite,
  onGuestPreview,
}) => {
  if (inviteLoading) {
    return (
      <p className={cx(wikiAuthStyles, 'private-archive-gate-note')}>Checking your family invite link…</p>
    );
  }

  if (isActiveInvite && resolvedInviteToken) {
    return (
      <>
        {destinationPreview ? (
          <div className={cx(wikiAuthStyles, 'private-archive-gate-preview')}>
            <p className={cx(wikiAuthStyles, 'private-archive-gate-preview-kind')}>
              {destinationPreview.kindLabel}
            </p>
            <h2 className={cx(wikiAuthStyles, 'private-archive-gate-preview-title')}>
              {destinationPreview.title}
            </h2>
            <p className={cx(wikiAuthStyles, 'private-archive-gate-preview-note')}>{leadCopy}</p>
          </div>
        ) : (
          <p className={cx(wikiAuthStyles, 'private-archive-gate-note')}>{leadCopy}</p>
        )}

        <div className={cx(wikiAuthStyles, 'private-archive-gate-guest-primary')}>
          <button
            type="button"
            className={joinClasses(
              cx(wikiChromeStyles, 'wiki-btn-primary wiki-btn-full'),
              cx(wikiAuthStyles, 'private-archive-gate-guest-btn')
            )}
            onClick={() => onGuestPreview(resolvedInviteToken)}
          >
            {guestButtonLabel}
          </button>
          <p className={cx(wikiAuthStyles, 'private-archive-gate-guest-caption')}>{guestCaption}</p>
        </div>

        {hasAnySignInProvider ? (
          <>
            <div className={cx(wikiAuthStyles, 'private-archive-gate-signin-divider')} role="separator">
              <span>Want lasting access?</span>
            </div>

            <div className={cx(wikiAuthStyles, 'private-archive-gate-signin-secondary')}>
              <h2 className={cx(wikiAuthStyles, 'private-archive-gate-signin-heading')}>
                Create or sign in to your family account
              </h2>
              <p className={cx(wikiAuthStyles, 'private-archive-gate-signin-subcopy')}>
                Use Google or any email address — no password to remember.
              </p>
              <AuthSignInFlow
                initialUrlError={urlError}
                inviteToken={resolvedInviteToken}
                nextPath={resolvedNextPath}
                showInviteHelper={false}
                submitButtonVariant="secondary"
                onNavigateToInvite={onNavigateToInvite}
              />
            </div>
          </>
        ) : (
          urlError && (
            <div className={cx(wikiAuthStyles, 'private-archive-gate-signin-secondary')}>
              <AuthSignInFlow
                initialUrlError={urlError}
                inviteToken={resolvedInviteToken}
                nextPath={resolvedNextPath}
                showInviteHelper={false}
                submitButtonVariant="secondary"
                onNavigateToInvite={onNavigateToInvite}
              />
            </div>
          )
        )}
      </>
    );
  }

  return (
    <>
      <p className={cx(wikiAuthStyles, 'private-archive-gate-note')}>{leadCopy}</p>

      <AuthSignInFlow
        initialUrlError={urlError}
        inviteToken={undefined}
        nextPath={resolvedNextPath}
        showInviteHelper={true}
        onNavigateToInvite={onNavigateToInvite}
      />
    </>
  );
};

/**
 * Full-page archival sign-in gate displayed on private Kinloom archives when
 * the visitor is anonymous and the archive bundle requires authentication,
 * or when landing on an /invite/<token> link.
 */
export const PrivateArchiveGate: React.FC<PrivateArchiveGateProps> = ({
  onNavigateToInvite,
  inviteToken,
  inviteNextPath,
  onStartGuestPreview = defaultStartGuestPreview,
}) => {
  const { siteConfig, authProviders, dataSource } = useArchiveData();
  const [urlError, setUrlError] = useState<AuthUrlError | null>(null);
  const { resolvedInviteToken, resolvedNextPath } = resolveInviteRouteContext(inviteToken, inviteNextPath);
  const { invitePreview, invitePreviewError, inviteLoading, retryInvitePreview } = useInvitePreview(
    resolvedInviteToken,
    dataSource,
    resolvedNextPath
  );

  useEffect(() => {
    const consumed = consumeAuthErrorFromWindow();
    if (consumed) {
      setUrlError(consumed);
    }
  }, []);

  const canSignInWithGoogle = Boolean(authProviders.google && dataSource.getGoogleSignInUrl?.('/'));
  const hasAnySignInProvider = Boolean(authProviders.magicLink || canSignInWithGoogle);

  const display = deriveGateDisplayState({
    resolvedInviteToken,
    inviteLoading,
    invitePreview,
    invitePreviewError,
    siteTitle: siteConfig.site.title,
    resolvedNextPath,
    fallbackNextPath: getCleanNextPath(),
    canSignInWithGoogle,
    hasMagicLink: authProviders.magicLink,
  });

  useDocumentTitle(display.isActiveInvite ? 'Invitation' : 'Sign In', {
    siteTitle: siteConfig.site.title,
  });

  const handleGuestPreview = (token: string): void => {
    const nextPath = resolvedNextPath ?? '/';
    onStartGuestPreview(buildGuestPreviewUrl(dataSource, token, nextPath));
  };

  const inviteNoticeText = display.inviteNotice
    ? [
        display.inviteNotice.feedback.title,
        display.inviteNotice.feedback.detail,
        display.inviteNotice.feedback.hint,
      ]
        .filter(Boolean)
        .join(' ')
    : '';
  const politeStatusMessage = inviteLoading
    ? 'Checking your family invite link…'
    : display.inviteNotice?.feedback.tone === 'info'
      ? inviteNoticeText
      : '';
  const assertiveErrorMessage =
    !inviteLoading && display.inviteNotice && display.inviteNotice.feedback.tone !== 'info'
      ? inviteNoticeText
      : '';

  return (
    <div className={cx(wikiAuthStyles, 'private-archive-gate')}>
      <main id="main-content" className={cx(wikiAuthStyles, 'private-archive-gate-main')}>
        <section
          className={cx(wikiAuthStyles, 'private-archive-gate-card')}
          aria-label={display.cardAriaLabel}
        >
          <div className={cx(wikiAuthStyles, 'private-archive-gate-brand')}>
            <KinloomMark size={26} />
            <span className={cx(wikiAuthStyles, 'private-archive-gate-kicker')}>{display.kickerText}</span>
          </div>

          <h1
            className={cx(wikiAuthStyles, 'private-archive-gate-title')}
            aria-label={display.headingAriaLabel}
          >
            {display.headingText}
          </h1>

          {display.inviterBadgeText && (
            <div className={cx(wikiAuthStyles, 'private-archive-gate-inviter-row')}>
              <span className={cx(wikiAuthStyles, 'private-archive-gate-inviter-badge')}>
                {display.inviterBadgeText}
              </span>
            </div>
          )}

          {siteConfig.site.description && (
            <p className={cx(wikiAuthStyles, 'private-archive-gate-desc')}>{siteConfig.site.description}</p>
          )}

          {display.inviteNotice && (
            <div
              className={joinClasses(
                cx(wikiPanelStyles, `wiki-status-banner is-${display.inviteNotice.feedback.tone}`),
                cx(wikiAuthStyles, 'wiki-auth-feedback')
              )}
            >
              <p className={cx(wikiAuthStyles, 'wiki-auth-feedback-title')}>
                <strong>{display.inviteNotice.feedback.title}</strong>
              </p>
              <p>{display.inviteNotice.feedback.detail}</p>
              {display.inviteNotice.feedback.hint && (
                <p className={cx(wikiAuthStyles, 'wiki-auth-feedback-hint')}>
                  {display.inviteNotice.feedback.hint}
                </p>
              )}
              {display.inviteNotice.canRetry && (
                <div className={cx(wikiAuthStyles, 'wiki-auth-feedback-actions')}>
                  <button
                    type="button"
                    className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
                    onClick={retryInvitePreview}
                  >
                    Try Again
                  </button>
                </div>
              )}
            </div>
          )}

          <PrivateArchiveGateBody
            inviteLoading={inviteLoading}
            leadCopy={display.leadCopy}
            destinationPreview={display.destinationPreview}
            urlError={urlError}
            isActiveInvite={display.isActiveInvite}
            hasAnySignInProvider={hasAnySignInProvider}
            resolvedInviteToken={resolvedInviteToken}
            resolvedNextPath={resolvedNextPath}
            guestButtonLabel={display.guestButtonLabel}
            guestCaption={display.guestCaption}
            onNavigateToInvite={onNavigateToInvite}
            onGuestPreview={handleGuestPreview}
          />
          <StatusAnnouncer message={politeStatusMessage} politeness="polite" />
          <StatusAnnouncer message={assertiveErrorMessage} politeness="assertive" />
        </section>
      </main>
      <KinloomFooter hideNav />
    </div>
  );
};
