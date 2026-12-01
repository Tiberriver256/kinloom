import type { InvitePreviewResponse } from '@kinloom/core';
import type React from 'react';
import { useEffect, useState } from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { cx } from '../../lib/cx.js';
import { KinloomFooter, KinloomMark } from '../KinloomFooter.js';
import { AuthSignInFlow, type AuthSignInFlowProps } from './AuthSignInFlow.js';
import { getInviteStripDismissKey } from './AuthStatusBanner.js';
import {
  type AuthUrlError,
  consumeAuthErrorFromWindow,
  formatInviteExpiryDate,
  parseInviteRoutePath,
  sanitizeUiNextPath,
} from './authErrorCopy.js';
import wikiAuthStyles from './WikiAuth.module.css';

export interface PrivateArchiveGateProps {
  onNavigateToInvite?: (invitePath: string) => void;
  inviteToken?: string | undefined;
  inviteNextPath?: string | undefined;
  onStartGuestPreview?: ((guestPreviewUrl: string) => void) | undefined;
  onVerifyOtpCode?: AuthSignInFlowProps['onVerifyOtpCode'];
}

const EXPIRED_INVITE_MESSAGE =
  'This guest invite link has expired. Sign in below if you already have an account, or ask the family member who invited you for a fresh link.';

function defaultStartGuestPreview(url: string): void {
  window.location.assign(url);
}

function dismissInviteBannerForGuestPreview(inviteLabel?: string | null): void {
  try {
    window.sessionStorage.setItem(getInviteStripDismissKey(inviteLabel ?? undefined), '1');
  } catch {
    // Ignore restricted sessionStorage environments.
  }
}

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

  const windowInviteRoute =
    inviteToken === undefined && typeof window !== 'undefined'
      ? parseInviteRoutePath(window.location.pathname, window.location.search)
      : null;
  const resolvedInviteToken = inviteToken ?? windowInviteRoute?.token ?? null;
  const resolvedNextPath =
    inviteNextPath !== undefined
      ? sanitizeUiNextPath(inviteNextPath)
      : (windowInviteRoute?.nextPath ?? undefined);

  const [invitePreview, setInvitePreview] = useState<InvitePreviewResponse | null>(null);
  const [inviteLoading, setInviteLoading] = useState<boolean>(Boolean(resolvedInviteToken));

  useEffect(() => {
    const consumed = consumeAuthErrorFromWindow();
    if (consumed) {
      setUrlError(consumed);
    }
  }, []);

  useEffect(() => {
    if (!resolvedInviteToken) {
      setInvitePreview(null);
      setInviteLoading(false);
      return undefined;
    }
    if (!dataSource.previewInvite) {
      setInvitePreview({ status: 'active', label: null, expires_at: null });
      setInviteLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    setInviteLoading(true);
    dataSource
      .previewInvite(resolvedInviteToken, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) {
          setInvitePreview(res);
          setInviteLoading(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setInvitePreview({ status: 'not_found', label: null, expires_at: null });
          setInviteLoading(false);
        }
      });
    return () => {
      controller.abort();
    };
  }, [resolvedInviteToken, dataSource]);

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
  const standardLeadCopy =
    canSignInWithGoogle && authProviders.magicLink
      ? 'Sign in with an invited family email link or your Google account. No password is needed.'
      : canSignInWithGoogle
        ? 'Sign in with your invited Google account to open this family archive.'
        : 'Enter your invited family email address. No password is needed, and we’ll email you a one-click sign-in link.';

  const activeInviteLeadCopy =
    canSignInWithGoogle && authProviders.magicLink
      ? 'Sign in with Google or your email below for permanent family access — no password needed.'
      : canSignInWithGoogle
        ? 'Sign in with your Google account below for permanent family access.'
        : 'Enter your email below to receive a one-click sign-in link for permanent family access.';

  const leadCopy = isActiveInvite ? activeInviteLeadCopy : standardLeadCopy;
  const formattedExpiry = isActiveInvite ? formatInviteExpiryDate(invitePreview?.expires_at) : null;
  const guestCaption = formattedExpiry
    ? `Temporary guest pass — expires ${formattedExpiry}`
    : 'Temporary guest pass';

  const handleGuestPreview = (token: string): void => {
    dismissInviteBannerForGuestPreview(invitePreview?.label);
    const nextPath = resolvedNextPath ?? '/';
    const guestUrl =
      dataSource.getInviteGuestPreviewUrl?.(token, nextPath) ??
      `/api/auth/invite/${encodeURIComponent(token)}${
        nextPath !== '/' ? `?next=${encodeURIComponent(nextPath)}` : ''
      }`;
    onStartGuestPreview(guestUrl);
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

          {inviteLoading ? (
            <p className={cx(wikiAuthStyles, 'private-archive-gate-note')} role="status" aria-live="polite">
              Checking your family invite link…
            </p>
          ) : (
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
                    onClick={() => handleGuestPreview(resolvedInviteToken)}
                  >
                    View without logging in
                  </button>
                  <p className={cx(wikiAuthStyles, 'private-archive-gate-guest-caption')}>{guestCaption}</p>
                </div>
              )}
            </>
          )}
        </section>
      </main>
      <KinloomFooter hideNav />
    </div>
  );
};
