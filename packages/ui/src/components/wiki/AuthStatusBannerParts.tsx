import type React from 'react';
import { Suspense, useLayoutEffect } from 'react';
import { cx } from '../../lib/cx.js';
import { lazyImport } from '../lazyImport.js';
import type { AuthFeedback, AuthUrlError } from './authErrorCopy.js';
import wikiAuthStyles from './WikiAuth.module.css';

const LazySignInModal = lazyImport(async () => {
  const module = await import('./SignInModal.js');
  return { default: module.SignInModal };
});

export function readDismissedState(storageKey: string): boolean {
  try {
    return typeof window !== 'undefined' && window.sessionStorage.getItem(storageKey) === '1';
  } catch {
    return false;
  }
}

export function writeDismissedState(storageKey: string): void {
  try {
    if (typeof window !== 'undefined') {
      window.sessionStorage.setItem(storageKey, '1');
    }
  } catch {
    // Ignore restricted sessionStorage environments; local component state still dismisses.
  }
}

/**
 * Sync rendered banner height into --auth-banner-height so --shell-chrome-offset
 * dynamically accounts for the invite/notice strip on full-viewport /map and /tree routes.
 */
export function useSyncAuthBannerHeight(
  bannerRef: React.RefObject<HTMLDivElement | null>,
  hasVisibleBanner: boolean
): void {
  useLayoutEffect(() => {
    if (typeof document === 'undefined') {
      return undefined;
    }
    const root = document.documentElement;
    const el = hasVisibleBanner ? bannerRef.current : null;
    if (!el) {
      root.style.setProperty('--auth-banner-height', '0px');
      return undefined;
    }
    const syncHeight = (): void => {
      const rectHeight = el.getBoundingClientRect().height;
      const measured = Math.ceil(rectHeight > 0 ? rectHeight : el.offsetHeight);
      root.style.setProperty('--auth-banner-height', `${measured}px`);
    };
    syncHeight();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncHeight) : null;
    observer?.observe(el);
    window.addEventListener('resize', syncHeight);
    return (): void => {
      observer?.disconnect();
      window.removeEventListener('resize', syncHeight);
      root.style.setProperty('--auth-banner-height', '0px');
    };
  }, [bannerRef, hasVisibleBanner]);
}

export interface InviteViewerBannerProps {
  bannerRef: React.RefObject<HTMLDivElement | null>;
  inviteLabel?: string | undefined;
  isInviteDismissed: boolean;
  signInOpen: boolean;
  urlAuthError: AuthUrlError | null;
  onOpenSignIn: () => void;
  onDismiss: () => void;
  onCloseSignIn: () => void;
}

export const InviteViewerBanner: React.FC<InviteViewerBannerProps> = ({
  bannerRef,
  inviteLabel,
  isInviteDismissed,
  signInOpen,
  urlAuthError,
  onOpenSignIn,
  onDismiss,
  onCloseSignIn,
}) => {
  const fullInviteText = `Family invite${inviteLabel ? ` (${inviteLabel})` : ''}`;

  return (
    <>
      {!isInviteDismissed && (
        <div
          ref={bannerRef}
          className={cx(wikiAuthStyles, 'wiki-auth-banner is-invite print-hide')}
          role="region"
          aria-label="Invite access notice"
        >
          <div className={cx(wikiAuthStyles, 'wiki-auth-banner-copy')}>
            <span className={cx(wikiAuthStyles, 'wiki-auth-banner-label')} title={fullInviteText}>
              {fullInviteText}
            </span>
            <span className={cx(wikiAuthStyles, 'wiki-auth-banner-sep')} aria-hidden="true">
              ·
            </span>
            <button
              type="button"
              className={cx(wikiAuthStyles, 'wiki-auth-banner-link')}
              onClick={onOpenSignIn}
            >
              Sign in for lasting access
            </button>
          </div>
          <button
            type="button"
            className={cx(wikiAuthStyles, 'wiki-auth-banner-dismiss')}
            aria-label="Dismiss family invite notice"
            title="Dismiss notice"
            onClick={onDismiss}
          >
            ×
          </button>
        </div>
      )}
      {signInOpen && (
        <Suspense fallback={null}>
          <LazySignInModal
            open={signInOpen}
            inviteLabel={inviteLabel}
            initialUrlError={urlAuthError}
            onClose={onCloseSignIn}
          />
        </Suspense>
      )}
    </>
  );
};

export interface AuthRedirectNoticeBannerProps {
  bannerRef: React.RefObject<HTMLDivElement | null>;
  feedback: AuthFeedback;
  onDismiss: () => void;
}

export const AuthRedirectNoticeBanner: React.FC<AuthRedirectNoticeBannerProps> = ({
  bannerRef,
  feedback,
  onDismiss,
}) => {
  const isInfo = feedback.tone === 'info';
  return (
    <div
      ref={bannerRef}
      className={cx(wikiAuthStyles, `wiki-auth-notice-bar is-${feedback.tone} print-hide`)}
      role={isInfo ? 'status' : 'alert'}
      aria-live={isInfo ? 'polite' : 'assertive'}
    >
      <div className={cx(wikiAuthStyles, 'wiki-auth-notice-copy')}>
        <strong>{feedback.title}.</strong> {feedback.detail}
      </div>
      <button
        type="button"
        className={cx(wikiAuthStyles, 'wiki-auth-banner-dismiss')}
        aria-label="Dismiss sign-in notice"
        title="Dismiss notice"
        onClick={onDismiss}
      >
        ×
      </button>
    </div>
  );
};
