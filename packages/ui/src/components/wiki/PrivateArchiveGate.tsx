import type React from 'react';
import { useEffect, useState } from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { KinloomFooter, KinloomMark } from '../KinloomFooter.js';
import { AuthSignInFlow, type AuthSignInFlowProps } from './AuthSignInFlow.js';
import { type AuthUrlError, consumeAuthErrorFromWindow, getCleanNextPath } from './authErrorCopy.js';
import {
  buildGuestPreviewUrl,
  defaultStartGuestPreview,
  deriveGateDisplayState,
  dismissInviteBannerForGuestPreview,
  EXPIRED_INVITE_MESSAGE,
  resolveInviteRouteContext,
  useInvitePreview,
} from './privateArchiveGateHelpers.js';
import wikiAuthStyles from './WikiAuth.module.css';
import wikiChromeStyles from './WikiChrome.module.css';

export interface PrivateArchiveGateProps {
  onNavigateToInvite?: (invitePath: string) => void;
  inviteToken?: string | undefined;
  inviteNextPath?: string | undefined;
  onStartGuestPreview?: ((guestPreviewUrl: string) => void) | undefined;
  onVerifyOtpCode?: AuthSignInFlowProps['onVerifyOtpCode'];
}

interface PrivateArchiveGateBodyProps {
  inviteLoading: boolean;
  leadCopy: string;
  urlError: AuthUrlError | null;
  isActiveInvite: boolean;
  resolvedInviteToken: string | null;
  resolvedNextPath: string | undefined;
  guestButtonLabel: string;
  guestCaption: string;
  onNavigateToInvite?: ((invitePath: string) => void) | undefined;
  onVerifyOtpCode?: AuthSignInFlowProps['onVerifyOtpCode'];
  onGuestPreview: (token: string) => void;
}

const PrivateArchiveGateBody: React.FC<PrivateArchiveGateBodyProps> = ({
  inviteLoading,
  leadCopy,
  urlError,
  isActiveInvite,
  resolvedInviteToken,
  resolvedNextPath,
  guestButtonLabel,
  guestCaption,
  onNavigateToInvite,
  onVerifyOtpCode,
  onGuestPreview,
}) => {
  if (inviteLoading) {
    return (
      <p className={cx(wikiAuthStyles, 'private-archive-gate-note')} role="status" aria-live="polite">
        Checking your family invite link…
      </p>
    );
  }

  if (isActiveInvite && resolvedInviteToken) {
    return (
      <>
        <p className={cx(wikiAuthStyles, 'private-archive-gate-note')}>{leadCopy}</p>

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

        <div className={cx(wikiAuthStyles, 'private-archive-gate-signin-divider')} role="separator">
          <span>Have a family account?</span>
        </div>

        <div className={cx(wikiAuthStyles, 'private-archive-gate-signin-secondary')}>
          <h2 className={cx(wikiAuthStyles, 'private-archive-gate-signin-heading')}>
            Sign in for permanent access and editing.
          </h2>
          <AuthSignInFlow
            initialUrlError={urlError}
            inviteToken={resolvedInviteToken}
            nextPath={resolvedNextPath}
            showInviteHelper={false}
            submitButtonVariant="secondary"
            onNavigateToInvite={onNavigateToInvite}
            onVerifyOtpCode={onVerifyOtpCode}
          />
        </div>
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
        onVerifyOtpCode={onVerifyOtpCode}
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
  onVerifyOtpCode,
}) => {
  const { siteConfig, authProviders, dataSource } = useArchiveData();
  const [urlError, setUrlError] = useState<AuthUrlError | null>(null);
  const { resolvedInviteToken, resolvedNextPath } = resolveInviteRouteContext(inviteToken, inviteNextPath);
  const { invitePreview, inviteLoading } = useInvitePreview(resolvedInviteToken, dataSource);

  useEffect(() => {
    const consumed = consumeAuthErrorFromWindow();
    if (consumed) {
      setUrlError(consumed);
    }
  }, []);

  const display = deriveGateDisplayState({
    resolvedInviteToken,
    inviteLoading,
    invitePreview,
    siteTitle: siteConfig.site.title,
    resolvedNextPath,
    fallbackNextPath: getCleanNextPath(),
    canSignInWithGoogle: Boolean(authProviders.google && dataSource.getGoogleSignInUrl?.('/')),
    hasMagicLink: authProviders.magicLink,
  });

  useEffect(() => {
    const archiveTitle = siteConfig.site.title.trim();
    if (archiveTitle) {
      document.title = display.isActiveInvite ? `Invitation — ${archiveTitle}` : `Sign In — ${archiveTitle}`;
    }
  }, [display.isActiveInvite, siteConfig.site.title]);

  const handleGuestPreview = (token: string): void => {
    dismissInviteBannerForGuestPreview(invitePreview?.label);
    const nextPath = resolvedNextPath ?? '/';
    onStartGuestPreview(buildGuestPreviewUrl(dataSource, token, nextPath));
  };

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

          {siteConfig.site.description && (
            <p className={cx(wikiAuthStyles, 'private-archive-gate-desc')}>{siteConfig.site.description}</p>
          )}

          {display.isExpiredInvite && (
            <div
              className={cx(wikiAuthStyles, 'private-archive-gate-expired-notice')}
              role="status"
              aria-live="polite"
            >
              <p>{EXPIRED_INVITE_MESSAGE}</p>
            </div>
          )}

          <PrivateArchiveGateBody
            inviteLoading={inviteLoading}
            leadCopy={display.leadCopy}
            urlError={urlError}
            isActiveInvite={display.isActiveInvite}
            resolvedInviteToken={resolvedInviteToken}
            resolvedNextPath={resolvedNextPath}
            guestButtonLabel={display.guestButtonLabel}
            guestCaption={display.guestCaption}
            onNavigateToInvite={onNavigateToInvite}
            onVerifyOtpCode={onVerifyOtpCode}
            onGuestPreview={handleGuestPreview}
          />
        </section>
      </main>
      <KinloomFooter hideNav />
    </div>
  );
};
