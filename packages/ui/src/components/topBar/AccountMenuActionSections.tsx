import type React from 'react';
import { clearShareIntakeStore } from '../../browser/shareIntakeStore.js';
import type { ArchiveSession } from '../../context/ArchiveDataContext.js';
import type { PwaInstallMode } from '../../hooks/usePwaInstallPrompt.js';
import { cx } from '../../lib/cx.js';
import topBarStyles from '../ExplorerTopBar.module.css';
import wikiChromeStyles from '../wiki/WikiChrome.module.css';
import { CalendarIcon, InstallAppIcon, PodcastIcon, ShareIcon } from './TopBarIcons.js';

export const AccountMenuHeader: React.FC<{
  readonly isSignedInMember: boolean;
  readonly isInviteViewer: boolean;
  readonly memberLabel: string;
  readonly session: ArchiveSession | null;
}> = ({ isSignedInMember, isInviteViewer, memberLabel, session }) => {
  if (isSignedInMember) {
    return (
      <div className={cx(wikiChromeStyles, 'topbar-account-menu-header')}>
        <strong>{memberLabel}</strong>
        <span className={cx(wikiChromeStyles, 'wiki-role-chip')}>
          {session?.role === 'admin' ? 'Admin' : session?.role === 'viewer' ? 'Viewer' : 'Editor'}
        </span>
      </div>
    );
  }
  if (isInviteViewer) {
    return (
      <div className={cx(wikiChromeStyles, 'topbar-account-menu-header')}>
        <strong>{session?.inviteLabel ? `Invite: ${session.inviteLabel}` : 'Family Invite'}</strong>
        <span className={cx(wikiChromeStyles, 'wiki-role-chip')}>Viewer</span>
      </div>
    );
  }
  return null;
};

export const AccountShareAndSignInItems: React.FC<{
  readonly isSignedInMember: boolean;
  readonly canShowTopBarShare: boolean;
  readonly canInviteFamily?: boolean | undefined;
  readonly isShareableSubpage: boolean;
  readonly showInviteSignIn: boolean;
  readonly onCloseAccount: () => void;
  readonly onOpenShareModal: (mode: 'archive' | 'page') => void;
  readonly onTopBarShare: () => void;
  readonly onOpenSignIn: () => void;
}> = ({
  isSignedInMember,
  canShowTopBarShare,
  canInviteFamily = true,
  isShareableSubpage,
  showInviteSignIn,
  onCloseAccount,
  onOpenShareModal,
  onTopBarShare,
  onOpenSignIn,
}) => (
  <>
    {isSignedInMember && (
      <li>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'topbar-account-item')}
          data-testid="account-menu-invite-family"
          onClick={() => {
            onCloseAccount();
            onOpenShareModal('archive');
          }}
        >
          <ShareIcon size={15} strokeWidth={1.6} />
          <span>{canInviteFamily ? 'Invite Family' : 'Share Archive'}</span>
        </button>
      </li>
    )}
    {isSignedInMember && isShareableSubpage && (
      <li>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'topbar-account-item')}
          data-testid="account-menu-share-page"
          onClick={() => {
            onCloseAccount();
            onOpenShareModal('page');
          }}
        >
          <ShareIcon size={15} strokeWidth={1.6} />
          <span>Share This Page</span>
        </button>
      </li>
    )}
    {!isSignedInMember && canShowTopBarShare && (
      <li className={cx(topBarStyles, 'topbar-account-item-mobile-only')}>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'topbar-account-item')}
          data-testid="archive-menu-share"
          onClick={onTopBarShare}
        >
          {isShareableSubpage ? 'Share This Page' : 'Share Archive'}
        </button>
      </li>
    )}
    {showInviteSignIn && (
      <li>
        <button type="button" className={cx(wikiChromeStyles, 'topbar-account-item')} onClick={onOpenSignIn}>
          Sign in to edit
        </button>
      </li>
    )}
  </>
);

export const AccountSubscribeItems: React.FC<{
  readonly calendarMenuLabel: string;
  readonly onCloseAccount: () => void;
  readonly onOpenCalendarModal?: (() => void) | undefined;
  readonly onOpenPodcastModal?: (() => void) | undefined;
}> = ({ calendarMenuLabel, onCloseAccount, onOpenCalendarModal, onOpenPodcastModal }) => (
  <>
    {onOpenCalendarModal && (
      <li>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'topbar-account-item')}
          data-testid="account-menu-subscribe-calendar"
          onClick={() => {
            onCloseAccount();
            onOpenCalendarModal();
          }}
        >
          <CalendarIcon size={15} strokeWidth={1.6} />
          <span>{calendarMenuLabel}</span>
        </button>
      </li>
    )}

    {onOpenPodcastModal && (
      <li>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'topbar-account-item')}
          data-testid="account-menu-subscribe-podcast"
          onClick={() => {
            onCloseAccount();
            onOpenPodcastModal();
          }}
        >
          <PodcastIcon size={15} strokeWidth={1.6} />
          <span>Subscribe to Podcast</span>
        </button>
      </li>
    )}
  </>
);

export const AccountInstallAppItem: React.FC<{
  readonly installMode?: PwaInstallMode | undefined;
  readonly onCloseAccount: () => void;
  readonly onInstallApp?: (() => void) | undefined;
}> = ({ installMode = 'hidden', onCloseAccount, onInstallApp }) => {
  if (installMode === 'hidden' || !onInstallApp) {
    return null;
  }
  const label = installMode === 'ios' ? 'Add to Home Screen' : 'Install App';
  return (
    <li>
      <button
        type="button"
        className={cx(wikiChromeStyles, 'topbar-account-item')}
        data-testid="account-menu-install-app"
        onClick={() => {
          onCloseAccount();
          onInstallApp();
        }}
      >
        <InstallAppIcon size={15} strokeWidth={1.6} />
        <span>{label}</span>
      </button>
    </li>
  );
};

export const AccountSignOutItem: React.FC<{
  readonly isSignedInMember: boolean;
  readonly hasLogout: boolean;
  readonly signingOut: boolean;
  readonly onLogout: () => void;
}> = ({ isSignedInMember, hasLogout, signingOut, onLogout }) => {
  if (!isSignedInMember || !hasLogout) {
    return null;
  }
  return (
    <li className={cx(topBarStyles, 'topbar-disclosure-danger-item')}>
      <button
        type="button"
        className={cx(wikiChromeStyles, 'topbar-account-item is-danger')}
        disabled={signingOut}
        onClick={() => {
          void clearShareIntakeStore();
          onLogout();
        }}
      >
        {signingOut ? 'Signing out…' : 'Sign Out'}
      </button>
    </li>
  );
};
