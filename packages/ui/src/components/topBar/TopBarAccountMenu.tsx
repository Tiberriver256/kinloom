import type React from 'react';
import { Suspense } from 'react';
import { Link } from 'react-router-dom';
import type { ArchiveCapabilities, ArchiveSession } from '../../context/ArchiveDataContext.js';
import type { useThemePreference } from '../../hooks/useThemePreference.js';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { isPluginNavRouteActive } from '../../lib/pluginNav.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import { PluginSlot } from '../../plugins/PluginContext.js';
import { initialsOf } from '../Atoms.js';
import topBarStyles from '../ExplorerTopBar.module.css';
import { lazyImport } from '../lazyImport.js';
import wikiChromeStyles from '../wiki/WikiChrome.module.css';
import { CalendarIcon, CaretDownIcon, MenuToggleIcon, PodcastIcon, ShareIcon } from './TopBarIcons.js';
import type { VisiblePluginNavRoute } from './TopBarPrimaryNav.js';

const LazyTopBarResearchEmailSwitch = lazyImport(async () => {
  const mod = await import('./TopBarResearchEmailSwitch.js');
  return { default: mod.TopBarResearchEmailSwitch };
});

export type TopBarThemePreference = ReturnType<typeof useThemePreference>['preference'];

export interface ActiveOverflowNavSectionInfo {
  readonly id: string;
  readonly label: string;
  readonly inDesktopAccountMenu: boolean;
}

export interface TopBarAccountTriggerProps {
  readonly isSignedInMember: boolean;
  readonly memberLabel: string;
  readonly accountOpen: boolean;
  readonly disclosureMenuId: string;
  readonly activeOverflowSection: ActiveOverflowNavSectionInfo | null;
  readonly accountTriggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly onToggle: (event: React.MouseEvent<HTMLButtonElement>) => void;
}

export const TopBarAccountTrigger: React.FC<TopBarAccountTriggerProps> = ({
  isSignedInMember,
  memberLabel,
  accountOpen,
  disclosureMenuId,
  activeOverflowSection,
  accountTriggerRef,
  onToggle,
}) => {
  const ariaDescription = activeOverflowSection
    ? `Current section: ${activeOverflowSection.label}`
    : undefined;

  if (isSignedInMember) {
    return (
      <button
        ref={accountTriggerRef}
        type="button"
        className={joinClasses(
          cx(wikiChromeStyles, `topbar-account-btn ${accountOpen ? 'is-open' : ''}`),
          activeOverflowSection ? cx(topBarStyles, 'topbar-menu-active-mobile') : '',
          activeOverflowSection?.inDesktopAccountMenu ? cx(topBarStyles, 'topbar-menu-active-desktop') : ''
        )}
        aria-expanded={accountOpen}
        aria-controls={disclosureMenuId}
        aria-label={`Account menu for ${memberLabel}`}
        aria-description={ariaDescription}
        data-active-section={activeOverflowSection?.label}
        title={
          activeOverflowSection
            ? `Account menu (${activeOverflowSection.label})`
            : `Account menu for ${memberLabel}`
        }
        onClick={onToggle}
      >
        <span
          className={cx(wikiChromeStyles, 'topbar-account-avatar')}
          data-initials={initialsOf(memberLabel)}
          aria-hidden="true"
        />
        <span className={cx(wikiChromeStyles, 'topbar-account-name')}>{memberLabel}</span>
        <CaretDownIcon className={cx(wikiChromeStyles, 'topbar-account-caret')} />
      </button>
    );
  }

  return (
    <button
      ref={accountTriggerRef}
      type="button"
      className={cx(
        topBarStyles,
        `topbar-mobile-icon-btn ${accountOpen ? 'is-open' : ''} ${activeOverflowSection ? 'topbar-menu-active-mobile' : ''}`
      )}
      aria-expanded={accountOpen}
      aria-controls={disclosureMenuId}
      aria-label="Archive menu"
      aria-description={ariaDescription}
      data-active-section={activeOverflowSection?.label}
      title={activeOverflowSection ? `Archive menu (${activeOverflowSection.label})` : 'Archive menu'}
      onClick={onToggle}
    >
      <MenuToggleIcon open={accountOpen} />
    </button>
  );
};

const AccountMenuHeader: React.FC<{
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

const AccountShareAndSignInItems: React.FC<{
  readonly isSignedInMember: boolean;
  readonly canShowTopBarShare: boolean;
  readonly isShareableSubpage: boolean;
  readonly showInviteSignIn: boolean;
  readonly onCloseAccount: () => void;
  readonly onOpenShareModal: (mode: 'archive' | 'page') => void;
  readonly onTopBarShare: () => void;
  readonly onOpenSignIn: () => void;
}> = ({
  isSignedInMember,
  canShowTopBarShare,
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
          <span>Invite Family</span>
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

const AccountMobileNavItems: React.FC<{
  readonly pathname: string;
  readonly navPluginRoutes: readonly VisiblePluginNavRoute[];
  readonly onOpenSources: () => void;
  readonly onCloseAccount: () => void;
}> = ({ pathname, navPluginRoutes, onOpenSources, onCloseAccount }) => (
  <>
    <li className={cx(topBarStyles, 'topbar-account-item-mobile-only')}>
      <button type="button" className={cx(wikiChromeStyles, 'topbar-account-item')} onClick={onOpenSources}>
        {KINLOOM_VOCABULARY.nav.sourceReader}
      </button>
    </li>

    <li className={cx(topBarStyles, 'topbar-account-item-mobile-only')}>
      <Link
        to="/evidence"
        className={joinClasses(
          cx(wikiChromeStyles, 'topbar-account-item'),
          pathname === '/evidence' ? 'active' : ''
        )}
        aria-current={pathname === '/evidence' ? 'page' : undefined}
        onClick={onCloseAccount}
      >
        {KINLOOM_VOCABULARY.nav.evidenceFull}
      </Link>
    </li>

    <li className={cx(topBarStyles, 'topbar-account-item-mobile-only')}>
      <Link
        to="/kinship"
        className={joinClasses(
          cx(wikiChromeStyles, 'topbar-account-item'),
          pathname === '/kinship' ? 'active' : ''
        )}
        aria-current={pathname === '/kinship' ? 'page' : undefined}
        onClick={onCloseAccount}
      >
        {KINLOOM_VOCABULARY.nav.kinshipFull}
      </Link>
    </li>

    {navPluginRoutes.map((route) => {
      const isActive = isPluginNavRouteActive(route, pathname);
      return (
        <li
          key={`mobile:${route.pluginId}:${route.path}`}
          className={cx(topBarStyles, 'topbar-account-item-mobile-only')}
        >
          <Link
            to={route.path}
            className={joinClasses(cx(wikiChromeStyles, 'topbar-account-item'), isActive ? 'active' : '')}
            aria-current={isActive ? 'page' : undefined}
            onClick={onCloseAccount}
          >
            {route.navIcon && (
              <span className={cx(topBarStyles, 'nav-pill-icon')} aria-hidden="true">
                {route.navIcon}
              </span>
            )}
            <span>{route.navLabel}</span>
          </Link>
        </li>
      );
    })}

    <PluginSlot name="topBarMobileMenu" as="fragment" />
  </>
);

const AppearanceRadioGroup: React.FC<{
  readonly preference: TopBarThemePreference;
  readonly systemTheme: 'light' | 'dark';
  readonly setPreference: (pref: TopBarThemePreference) => void;
}> = ({ preference, systemTheme, setPreference }) => {
  const options = [
    {
      value: 'light',
      label: 'Light',
      hint: null,
      ariaLabel: buildAccessibleName('Light', 'theme', { separator: ' ' }),
    },
    {
      value: 'dark',
      label: 'Dark',
      hint: null,
      ariaLabel: buildAccessibleName('Dark', 'theme', { separator: ' ' }),
    },
    {
      value: 'system',
      label: 'System',
      hint: ` (${systemTheme})`,
      ariaLabel: buildAccessibleName(`System (${systemTheme})`, 'theme', { separator: ' ' }),
    },
  ] as const;

  return (
    <li>
      <hr className={cx(wikiChromeStyles, 'topbar-account-divider')} style={{ border: 0 }} />
      <div className={cx(wikiChromeStyles, 'topbar-theme-group')} role="radiogroup" aria-label="Appearance">
        <div className={cx(wikiChromeStyles, 'topbar-theme-group-label')} aria-hidden="true">
          Appearance
        </div>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={preference === option.value}
            aria-label={option.ariaLabel}
            className={cx(
              wikiChromeStyles,
              `topbar-account-item topbar-theme-option ${preference === option.value ? 'active' : ''}`
            )}
            onClick={() => {
              setPreference(option.value);
            }}
          >
            <span className={cx(wikiChromeStyles, 'topbar-theme-check')} aria-hidden="true">
              {preference === option.value ? '●' : '○'}
            </span>
            <span>
              {option.label}
              {option.hint && (
                <span className={cx(wikiChromeStyles, 'topbar-theme-system-hint')}>{option.hint}</span>
              )}
            </span>
          </button>
        ))}
      </div>
    </li>
  );
};

const KeyboardPreferencesGroup: React.FC<{
  readonly singleKeyShortcutsEnabled?: boolean | undefined;
  readonly setSingleKeyShortcutsEnabled?: ((enabled: boolean) => void) | undefined;
}> = ({ singleKeyShortcutsEnabled = true, setSingleKeyShortcutsEnabled }) => {
  if (!setSingleKeyShortcutsEnabled) {
    return null;
  }

  return (
    <li className={cx(topBarStyles, 'topbar-shortcuts-item')}>
      <hr className={cx(wikiChromeStyles, 'topbar-account-divider')} style={{ border: 0 }} />
      <div
        className={cx(wikiChromeStyles, 'topbar-menu-group')}
        role="group"
        aria-label="Keyboard preferences"
      >
        <div className={cx(wikiChromeStyles, 'topbar-theme-group-label')} aria-hidden="true">
          Keyboard
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={singleKeyShortcutsEnabled}
          className={cx(
            wikiChromeStyles,
            `topbar-account-item topbar-shortcut-switch ${singleKeyShortcutsEnabled ? 'active' : ''}`
          )}
          onClick={() => {
            setSingleKeyShortcutsEnabled(!singleKeyShortcutsEnabled);
          }}
        >
          <span>Single-key shortcuts</span>
          <span className={cx(wikiChromeStyles, 'topbar-shortcut-switch-state')} aria-hidden="true">
            {singleKeyShortcutsEnabled ? 'On' : 'Off'}
          </span>
        </button>
      </div>
    </li>
  );
};

const MobileGuideMenuSection: React.FC<{
  readonly onOpenGuide: () => void;
  readonly onOpenChecklist: () => void;
  readonly onOpenShortcuts: () => void;
  readonly onResetOnboarding: () => void;
}> = ({ onOpenGuide, onOpenChecklist, onOpenShortcuts, onResetOnboarding }) => (
  <li className={cx(topBarStyles, 'topbar-account-item-mobile-only topbar-mobile-guide-li')}>
    <hr className={cx(wikiChromeStyles, 'topbar-account-divider')} style={{ border: 0 }} />
    <div className={cx(wikiChromeStyles, 'topbar-menu-group')} role="group" aria-label="Guide and help">
      <div className={cx(wikiChromeStyles, 'topbar-theme-group-label')} aria-hidden="true">
        Guide
      </div>
      <button type="button" className={cx(wikiChromeStyles, 'topbar-account-item')} onClick={onOpenGuide}>
        Archive Guide
      </button>
      <button type="button" className={cx(wikiChromeStyles, 'topbar-account-item')} onClick={onOpenChecklist}>
        Getting Started Checklist
      </button>
      <button
        type="button"
        className={joinClasses(
          cx(wikiChromeStyles, 'topbar-account-item'),
          cx(topBarStyles, 'topbar-shortcuts-item')
        )}
        onClick={onOpenShortcuts}
      >
        Keyboard Shortcuts
      </button>
      <details className={cx(topBarStyles, 'topbar-quiet-reset')}>
        <summary className={cx(topBarStyles, 'topbar-quiet-reset-summary')}>Reset progress</summary>
        <button
          type="button"
          className={joinClasses(
            cx(wikiChromeStyles, 'topbar-account-item'),
            cx(topBarStyles, 'topbar-quiet-secondary-item')
          )}
          onClick={onResetOnboarding}
        >
          Reset Tutorial &amp; Onboarding Progress
        </button>
      </details>
    </div>
  </li>
);

const ResearchEmailPreferencesGroup: React.FC<{
  readonly isSignedInMember: boolean;
  readonly discussionsAvailable: boolean;
  readonly researchEmailOptOut: boolean | null;
  readonly loading: boolean;
  readonly onToggle: (() => void) | undefined;
}> = ({ isSignedInMember, discussionsAvailable, researchEmailOptOut, loading, onToggle }) => {
  if (!isSignedInMember || !discussionsAvailable || !onToggle) {
    return null;
  }
  return (
    <Suspense fallback={null}>
      <LazyTopBarResearchEmailSwitch
        researchEmailOptOut={researchEmailOptOut}
        loading={loading}
        onToggle={onToggle}
      />
    </Suspense>
  );
};

const AccountAdminLinks: React.FC<{
  readonly pathname: string;
  readonly isSignedInMember: boolean;
  readonly capabilities: ArchiveCapabilities;
  readonly canViewResearchQueue: boolean;
  readonly openResearchCount: number | null;
  readonly onCloseAccount: () => void;
}> = ({
  pathname,
  isSignedInMember,
  capabilities,
  canViewResearchQueue,
  openResearchCount,
  onCloseAccount,
}) => (
  <>
    {canViewResearchQueue && (
      <li>
        <Link
          to="/research"
          className={cx(
            wikiChromeStyles,
            `topbar-account-item topbar-shortcut-switch ${pathname === '/research' ? 'active' : ''}`
          )}
          aria-current={pathname === '/research' ? 'page' : undefined}
          onClick={onCloseAccount}
        >
          <span>{KINLOOM_VOCABULARY.nav.researchQueue}</span>
          {openResearchCount !== null && openResearchCount > 0 && (
            <span className={cx(wikiChromeStyles, 'wiki-role-chip')}>{openResearchCount}</span>
          )}
        </Link>
      </li>
    )}

    {isSignedInMember && capabilities.hasRevisionHistory && (
      <li>
        <Link
          to="/changes"
          className={cx(wikiChromeStyles, `topbar-account-item ${pathname === '/changes' ? 'active' : ''}`)}
          aria-current={pathname === '/changes' ? 'page' : undefined}
          onClick={onCloseAccount}
        >
          {KINLOOM_VOCABULARY.nav.recentChanges}
        </Link>
      </li>
    )}

    {isSignedInMember && capabilities.canManageSite && (
      <li>
        <Link
          to="/admin"
          className={cx(wikiChromeStyles, `topbar-account-item ${pathname === '/admin' ? 'active' : ''}`)}
          aria-current={pathname === '/admin' ? 'page' : undefined}
          onClick={onCloseAccount}
        >
          {KINLOOM_VOCABULARY.nav.siteSettings}
        </Link>
      </li>
    )}
  </>
);

export interface TopBarAccountMenuProps {
  readonly disclosureMenuId: string;
  readonly accountDropdownRef: React.RefObject<HTMLElement | null>;
  readonly isMobileViewport?: boolean;
  readonly pathname: string;
  readonly isSignedInMember: boolean;
  readonly isInviteViewer: boolean;
  readonly showInviteSignIn: boolean;
  readonly canShowTopBarShare: boolean;
  readonly isShareableSubpage: boolean;
  readonly memberLabel: string;
  readonly session: ArchiveSession | null;
  readonly capabilities: ArchiveCapabilities;
  readonly canViewResearchQueue?: boolean | undefined;
  readonly openResearchCount?: number | null | undefined;
  readonly discussionsAvailable?: boolean | undefined;
  readonly researchEmailOptOut?: boolean | null | undefined;
  readonly researchPreferencesLoading?: boolean | undefined;
  readonly onToggleResearchEmailNotifications?: (() => void) | undefined;
  readonly hasLogout: boolean;
  readonly signingOut: boolean;
  readonly hasOnboarding: boolean;
  readonly navPluginRoutes: readonly VisiblePluginNavRoute[];
  readonly preference: TopBarThemePreference;
  readonly systemTheme: 'light' | 'dark';
  readonly setPreference: (pref: TopBarThemePreference) => void;
  readonly singleKeyShortcutsEnabled?: boolean;
  readonly setSingleKeyShortcutsEnabled?: (enabled: boolean) => void;
  readonly onCloseAccount: () => void;
  readonly onOpenShareModal: (mode: 'archive' | 'page') => void;
  readonly onOpenCalendarModal?: (() => void) | undefined;
  readonly calendarMenuLabel?: string | undefined;
  readonly onOpenPodcastModal?: (() => void) | undefined;
  readonly onTopBarShare: () => void;
  readonly onOpenSignIn: () => void;
  readonly onOpenSources: () => void;
  readonly onOpenGuide: () => void;
  readonly onOpenChecklist: () => void;
  readonly onOpenShortcuts: () => void;
  readonly onResetOnboarding: () => void;
  readonly onLogout: () => void;
}

export const TopBarAccountMenu: React.FC<TopBarAccountMenuProps> = ({
  disclosureMenuId,
  accountDropdownRef,
  isMobileViewport = false,
  pathname,
  isSignedInMember,
  isInviteViewer,
  showInviteSignIn,
  canShowTopBarShare,
  isShareableSubpage,
  memberLabel,
  session,
  capabilities,
  canViewResearchQueue = false,
  openResearchCount = null,
  discussionsAvailable = false,
  researchEmailOptOut = null,
  researchPreferencesLoading = false,
  onToggleResearchEmailNotifications,
  hasLogout,
  signingOut,
  hasOnboarding,
  navPluginRoutes,
  preference,
  systemTheme,
  setPreference,
  singleKeyShortcutsEnabled,
  setSingleKeyShortcutsEnabled,
  onCloseAccount,
  onOpenShareModal,
  onOpenCalendarModal,
  calendarMenuLabel = 'Subscribe to Calendar',
  onOpenPodcastModal,
  onTopBarShare,
  onOpenSignIn,
  onOpenSources,
  onOpenGuide,
  onOpenChecklist,
  onOpenShortcuts,
  onResetOnboarding,
  onLogout,
}) => {
  const menuClassName = joinClasses(
    cx(wikiChromeStyles, 'topbar-account-menu'),
    cx(topBarStyles, 'topbar-disclosure-panel')
  );
  const menuLabel = isSignedInMember ? 'Account options' : 'Archive menu';
  const menuChildren = (
    <>
      <AccountMenuHeader
        isSignedInMember={isSignedInMember}
        isInviteViewer={isInviteViewer}
        memberLabel={memberLabel}
        session={session}
      />

      <ul className={cx(topBarStyles, 'topbar-disclosure-list')}>
        <AccountShareAndSignInItems
          isSignedInMember={isSignedInMember}
          canShowTopBarShare={canShowTopBarShare}
          isShareableSubpage={isShareableSubpage}
          showInviteSignIn={showInviteSignIn}
          onCloseAccount={onCloseAccount}
          onOpenShareModal={onOpenShareModal}
          onTopBarShare={onTopBarShare}
          onOpenSignIn={onOpenSignIn}
        />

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

        <AccountMobileNavItems
          pathname={pathname}
          navPluginRoutes={navPluginRoutes}
          onOpenSources={onOpenSources}
          onCloseAccount={onCloseAccount}
        />

        {hasOnboarding && (
          <MobileGuideMenuSection
            onOpenGuide={onOpenGuide}
            onOpenChecklist={onOpenChecklist}
            onOpenShortcuts={onOpenShortcuts}
            onResetOnboarding={onResetOnboarding}
          />
        )}

        <AccountAdminLinks
          pathname={pathname}
          isSignedInMember={isSignedInMember}
          capabilities={capabilities}
          canViewResearchQueue={canViewResearchQueue}
          openResearchCount={openResearchCount}
          onCloseAccount={onCloseAccount}
        />

        <ResearchEmailPreferencesGroup
          isSignedInMember={isSignedInMember}
          discussionsAvailable={discussionsAvailable}
          researchEmailOptOut={researchEmailOptOut}
          loading={researchPreferencesLoading}
          onToggle={onToggleResearchEmailNotifications}
        />

        <AppearanceRadioGroup
          preference={preference}
          systemTheme={systemTheme}
          setPreference={setPreference}
        />

        <KeyboardPreferencesGroup
          singleKeyShortcutsEnabled={singleKeyShortcutsEnabled}
          setSingleKeyShortcutsEnabled={setSingleKeyShortcutsEnabled}
        />

        {isSignedInMember && hasLogout && (
          <li className={cx(topBarStyles, 'topbar-disclosure-danger-item')}>
            <button
              type="button"
              className={cx(wikiChromeStyles, 'topbar-account-item is-danger')}
              disabled={signingOut}
              onClick={onLogout}
            >
              {signingOut ? 'Signing out…' : 'Sign Out'}
            </button>
          </li>
        )}
      </ul>
    </>
  );

  if (isMobileViewport) {
    return (
      <dialog
        id={disclosureMenuId}
        ref={(node) => {
          accountDropdownRef.current = node;
        }}
        open
        aria-modal="true"
        className={menuClassName}
        aria-label={menuLabel}
      >
        {menuChildren}
      </dialog>
    );
  }

  return (
    <nav id={disclosureMenuId} ref={accountDropdownRef} className={menuClassName} aria-label={menuLabel}>
      {menuChildren}
    </nav>
  );
};
