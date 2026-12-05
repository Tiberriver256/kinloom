import type React from 'react';
import { useEffect, useState } from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { cx } from '../../lib/cx.js';
import { KinloomFooter, KinloomMark } from '../KinloomFooter.js';
import { AuthSignInFlow, type AuthSignInFlowProps } from './AuthSignInFlow.js';
import { type AuthUrlError, consumeAuthErrorFromWindow, getCleanNextPath } from './authErrorCopy.js';
import {
  buildGuestPreviewUrl,
  defaultStartGuestPreview,
  dismissInviteBannerForGuestPreview,
  EXPIRED_INVITE_MESSAGE,
  formatGuestPassCaption,
  resolveGateLeadCopy,
  resolveInviteRouteContext,
  resolvePrivateGateDestinationCopy,
  useInvitePreview,
} from './privateArchiveGateHelpers.js';
import wikiAuthStyles from './WikiAuth.module.css';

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

  return (
    <>
      <p className={cx(wikiAuthStyles, 'private-archive-gate-note')}>{leadCopy}</p>

      <AuthSignInFlow
        initialUrlError={urlError}
        inviteToken={isActiveInvite ? resolvedInviteToken : undefined}
        nextPath={resolvedNextPath}
        showInviteHelper={!isActiveInvite}
        onNavigateToInvite={onNavigateToInvite}
        onVerifyOtpCode={onVerifyOtpCode}
      />

      {isActiveInvite && resolvedInviteToken && (
        <div className={cx(wikiAuthStyles, 'private-archive-gate-guest')}>
          <button
            type="button"
            className={cx(wikiAuthStyles, 'private-archive-gate-guest-btn')}
            onClick={() => onGuestPreview(resolvedInviteToken)}
          >
            View without logging in
          </button>
          <p className={cx(wikiAuthStyles, 'private-archive-gate-guest-caption')}>{guestCaption}</p>
        </div>
      )}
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

  const isActiveInvite = Boolean(resolvedInviteToken && !inviteLoading && invitePreview?.status === 'active');
  const isExpiredInvite = Boolean(
    resolvedInviteToken && !inviteLoading && invitePreview && invitePreview.status !== 'active'
  );

  useEffect(() => {
    const archiveTitle = siteConfig.site.title.trim();
    if (archiveTitle) {
      document.title = isActiveInvite ? `Invitation — ${archiveTitle}` : `Sign In — ${archiveTitle}`;
    }
  }, [isActiveInvite, siteConfig.site.title]);

  const canSignInWithGoogle = Boolean(authProviders.google && dataSource.getGoogleSignInUrl?.('/'));
  const destinationCopy = !isActiveInvite
    ? resolvePrivateGateDestinationCopy(resolvedNextPath ?? getCleanNextPath(), siteConfig.site.title)
    : null;
  const leadCopy =
    destinationCopy ?? resolveGateLeadCopy(isActiveInvite, canSignInWithGoogle, authProviders.magicLink);
  const guestCaption = formatGuestPassCaption(isActiveInvite, invitePreview?.expires_at);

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
          aria-label={`Sign in to ${siteConfig.site.title}`}
        >
          <div className={cx(wikiAuthStyles, 'private-archive-gate-brand')}>
            <KinloomMark size={26} />
            <span className={cx(wikiAuthStyles, 'private-archive-gate-kicker')}>
              {isActiveInvite ? 'Family Invitation' : 'Private Family Archive'}
            </span>
          </div>

          <h1
            className={cx(wikiAuthStyles, 'private-archive-gate-title')}
            aria-label={isActiveInvite ? `You’ve been invited to ${siteConfig.site.title}` : undefined}
          >
            {isActiveInvite ? `You’ve been invited to ${siteConfig.site.title}` : siteConfig.site.title}
          </h1>

          {siteConfig.site.description && (
            <p className={cx(wikiAuthStyles, 'private-archive-gate-desc')}>{siteConfig.site.description}</p>
          )}

          {isExpiredInvite && (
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
            leadCopy={leadCopy}
            urlError={urlError}
            isActiveInvite={isActiveInvite}
            resolvedInviteToken={resolvedInviteToken}
            resolvedNextPath={resolvedNextPath}
            guestCaption={guestCaption}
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
