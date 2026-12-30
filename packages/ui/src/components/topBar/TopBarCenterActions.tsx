import type React from 'react';
import { Link } from 'react-router-dom';
import { useArchiveActiveYear } from '../../context/ArchiveUiContext.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import topBarStyles from '../ExplorerTopBar.module.css';
import wikiChromeStyles from '../wiki/WikiChrome.module.css';
import { TopBarAccountTrigger } from './TopBarAccountTrigger.js';
import { SearchIcon, ShareIcon, ThemeToggleIcon } from './TopBarIcons.js';
import type { ActiveOverflowNavSection } from './topBarRouteContext.js';

export interface TopBarCenterActionsProps {
  readonly pathname: string;
  readonly canShowTopBarShare: boolean;
  readonly topBarShareLabel: string;
  readonly isDark: boolean;
  readonly showInviteSignIn: boolean;
  readonly isSignedInMember: boolean;
  readonly memberLabel: string;
  readonly accountOpen: boolean;
  readonly disclosureMenuId: string;
  readonly activeOverflowSection: ActiveOverflowNavSection | null;
  readonly isMobileViewport: boolean;
  readonly accountMenuRef: React.RefObject<HTMLDivElement | null>;
  readonly accountTriggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly accountMenuNode: React.ReactNode;
  readonly guideMenuNode: React.ReactNode;
  readonly singleKeyShortcutsEnabled?: boolean;
  readonly onOpenSearch: () => void;
  readonly onTopBarShare: () => void;
  readonly onToggleQuickTheme: () => void;
  readonly onOpenSignIn: () => void;
  readonly onToggleAccount: (event: React.MouseEvent<HTMLButtonElement>) => void;
}

const TopBarActiveYearReadout: React.FC<{
  readonly pathname: string;
}> = ({ pathname }) => {
  const activeYear = useArchiveActiveYear();
  if (activeYear === null || !pathname.startsWith('/person/')) {
    return null;
  }
  return (
    <Link
      to={`/time?year=${activeYear}`}
      className={cx(topBarStyles, 'year-readout')}
      aria-live="polite"
      title={`Active timeline year ${activeYear} — see where everyone was in ${activeYear}`}
      aria-label={`Timeline year ${activeYear} — see where everyone was in ${activeYear}`}
    >
      {activeYear}
    </Link>
  );
};

export const TopBarCenterActions: React.FC<TopBarCenterActionsProps> = ({
  pathname,
  canShowTopBarShare,
  topBarShareLabel,
  isDark,
  showInviteSignIn,
  isSignedInMember,
  memberLabel,
  accountOpen,
  disclosureMenuId,
  activeOverflowSection,
  isMobileViewport,
  accountMenuRef,
  accountTriggerRef,
  accountMenuNode,
  guideMenuNode,
  singleKeyShortcutsEnabled = true,
  onOpenSearch,
  onTopBarShare,
  onToggleQuickTheme,
  onOpenSignIn,
  onToggleAccount,
}) => (
  <div className={cx(topBarStyles, 'topbar-center')}>
    <TopBarActiveYearReadout pathname={pathname} />

    <button
      type="button"
      className={cx(topBarStyles, 'topbar-utility-btn nav-search-btn nav-pill-desktop-only')}
      onClick={onOpenSearch}
      aria-label={
        singleKeyShortcutsEnabled ? KINLOOM_VOCABULARY.nav.searchDesktop : KINLOOM_VOCABULARY.nav.searchAria
      }
      aria-keyshortcuts={singleKeyShortcutsEnabled ? '/ Meta+K Control+K' : 'Meta+K Control+K'}
      title={
        singleKeyShortcutsEnabled
          ? KINLOOM_VOCABULARY.nav.searchTooltip
          : 'Search people, places, events, and source pages (⌘K)'
      }
    >
      <span>Search</span>
      {singleKeyShortcutsEnabled && (
        <>
          {' '}
          <kbd translate="no" className={joinClasses('kl-kbd', cx(topBarStyles, 'nav-search-kbd'))}>
            /
          </kbd>
        </>
      )}
    </button>

    {canShowTopBarShare && (
      <button
        type="button"
        className={cx(topBarStyles, 'topbar-theme-btn nav-pill-desktop-only')}
        data-testid="topbar-share-desktop-btn"
        onClick={onTopBarShare}
        aria-label={topBarShareLabel}
        title={topBarShareLabel}
      >
        <ShareIcon />
      </button>
    )}

    <button
      type="button"
      className={cx(topBarStyles, 'topbar-theme-btn')}
      onClick={onToggleQuickTheme}
      aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
    >
      <ThemeToggleIcon isDark={isDark} />
    </button>

    {showInviteSignIn && (
      <button
        type="button"
        className={cx(topBarStyles, 'topbar-utility-btn topbar-invite-signin-btn')}
        aria-label={KINLOOM_VOCABULARY.nav.signInForLastingAccess}
        onClick={onOpenSignIn}
      >
        <span>
          Sign in<span className={cx(topBarStyles, 'topbar-invite-signin-suffix')}> for lasting access</span>
        </span>
      </button>
    )}

    {isSignedInMember && (
      <button
        type="button"
        className={cx(topBarStyles, 'topbar-mobile-icon-btn')}
        data-testid="topbar-share-btn"
        onClick={onTopBarShare}
        aria-label={topBarShareLabel}
        title={topBarShareLabel}
      >
        <ShareIcon size={17} />
      </button>
    )}

    <button
      type="button"
      className={cx(topBarStyles, 'topbar-mobile-icon-btn')}
      onClick={onOpenSearch}
      aria-label={KINLOOM_VOCABULARY.nav.searchAria}
      title={KINLOOM_VOCABULARY.nav.searchAria}
    >
      <SearchIcon />
    </button>

    <div
      className={joinClasses(
        cx(wikiChromeStyles, 'topbar-account'),
        cx(topBarStyles, isSignedInMember ? '' : 'topbar-account-mobile-only')
      )}
      ref={accountMenuRef}
    >
      <TopBarAccountTrigger
        isSignedInMember={isSignedInMember}
        memberLabel={memberLabel}
        accountOpen={accountOpen}
        disclosureMenuId={disclosureMenuId}
        activeOverflowSection={activeOverflowSection}
        accountTriggerRef={accountTriggerRef}
        onToggle={onToggleAccount}
      />
      {!isMobileViewport && accountMenuNode}
    </div>

    {guideMenuNode}
  </div>
);
