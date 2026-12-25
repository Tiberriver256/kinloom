import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useOptionalArchiveUiActions } from '../../context/ArchiveUiContext.js';
import {
  AuthRedirectNoticeBanner,
  InviteViewerBanner,
  readDismissedState,
  useSyncAuthBannerHeight,
  writeDismissedState,
} from './AuthStatusBannerParts.js';
import { type AuthUrlError, consumeAuthErrorFromWindow, resolveAuthFeedback } from './authErrorCopy.js';

export function getInviteStripDismissKey(inviteLabel?: string): string {
  const normalized = inviteLabel?.trim() || 'default';
  return `kinloom:invite-strip-dismissed:${normalized}`;
}

interface BannerVisibilityState {
  isInviteViewer: boolean;
  inviteStorageKey: string | null;
  isInviteDismissed: boolean;
  effectiveSignInOpen: boolean;
  showInviteStrip: boolean;
  hasVisibleBanner: boolean;
}

function deriveBannerVisibility(
  session: { principal_kind?: string; inviteLabel?: string } | null | undefined,
  signInOpen: boolean,
  dismissedKey: string | null,
  urlAuthError: AuthUrlError | null
): BannerVisibilityState {
  const isInviteViewer = session?.principal_kind === 'invite_viewer';
  const inviteStorageKey = isInviteViewer ? getInviteStripDismissKey(session.inviteLabel) : null;
  const isInviteDismissed =
    inviteStorageKey !== null && (dismissedKey === inviteStorageKey || readDismissedState(inviteStorageKey));
  const effectiveSignInOpen = signInOpen || (isInviteViewer && urlAuthError !== null);
  const showInviteStrip = Boolean(session && isInviteViewer && !isInviteDismissed);
  const hasVisibleBanner = Boolean(showInviteStrip || (session && !isInviteViewer && urlAuthError !== null));
  return {
    isInviteViewer,
    inviteStorageKey,
    isInviteDismissed,
    effectiveSignInOpen,
    showInviteStrip,
    hasVisibleBanner,
  };
}

/**
 * Displays a whisper-thin, dismissible single-line strip for read-only invite viewers,
 * and surfaces friendly auth/invite redirect notices when returning from an OAuth,
 * magic-link, or invite failure while already inside the archive.
 */
export const AuthStatusBanner: React.FC = () => {
  const { session, authProviders } = useArchiveData();
  const archiveUiActions = useOptionalArchiveUiActions();
  const setInviteBannerVisible = archiveUiActions?.setInviteBannerVisible;
  const [signInOpen, setSignInOpen] = useState(false);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [urlAuthError, setUrlAuthError] = useState<AuthUrlError | null>(null);
  const bannerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const consumed = consumeAuthErrorFromWindow();
    if (consumed) {
      setUrlAuthError(consumed);
    }
  }, []);

  const state = deriveBannerVisibility(session, signInOpen, dismissedKey, urlAuthError);

  useEffect(() => {
    if (!setInviteBannerVisible) {
      return undefined;
    }
    setInviteBannerVisible(state.showInviteStrip);
    return (): void => {
      setInviteBannerVisible(false);
    };
  }, [setInviteBannerVisible, state.showInviteStrip]);

  useSyncAuthBannerHeight(bannerRef, state.hasVisibleBanner);

  if (!session) {
    return null;
  }

  if (state.isInviteViewer && state.inviteStorageKey !== null) {
    if (state.isInviteDismissed && !state.effectiveSignInOpen && urlAuthError === null) {
      return null;
    }
    const storageKey = state.inviteStorageKey;
    return (
      <InviteViewerBanner
        bannerRef={bannerRef}
        inviteLabel={session.inviteLabel}
        isInviteDismissed={state.isInviteDismissed}
        signInOpen={state.effectiveSignInOpen}
        urlAuthError={urlAuthError}
        onOpenSignIn={() => {
          setSignInOpen(true);
        }}
        onDismiss={() => {
          writeDismissedState(storageKey);
          setDismissedKey(storageKey);
        }}
        onCloseSignIn={() => {
          setSignInOpen(false);
          setUrlAuthError(null);
        }}
      />
    );
  }

  if (!urlAuthError) {
    return null;
  }

  const feedback = resolveAuthFeedback({
    code: urlAuthError.code,
    provider: urlAuthError.provider,
    hasGoogleProvider: authProviders.google,
  });

  return (
    <AuthRedirectNoticeBanner
      bannerRef={bannerRef}
      feedback={feedback}
      onDismiss={() => {
        setUrlAuthError(null);
      }}
    />
  );
};
