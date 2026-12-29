import type React from 'react';
import { useEffect } from 'react';
import type { ArchiveCapabilities, ArchiveSession } from '../../context/ArchiveDataContext.js';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
import { type PwaInstallMode, usePwaInstallPrompt } from '../../hooks/usePwaInstallPrompt.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { PluginSlot } from '../../plugins/PluginContext.js';
import topBarStyles from '../ExplorerTopBar.module.css';
import wikiChromeStyles from '../wiki/WikiChrome.module.css';
import {
  AccountInstallAppItem,
  AccountMenuHeader,
  AccountShareAndSignInItems,
  AccountSignOutItem,
  AccountSubscribeItems,
} from './AccountMenuActionSections.js';
import {
  AccountAdminLinks,
  AccountMobileNavItems,
  MobileGuideMenuSection,
} from './AccountMenuNavSections.js';
import {
  AppearanceRadioGroup,
  KeyboardPreferencesGroup,
  ResearchEmailPreferencesGroup,
  type TopBarThemePreference,
} from './AccountMenuPreferences.js';
import type { VisiblePluginNavRoute } from './TopBarPrimaryNav.js';
import { getVisibleMenuControls } from './useTopBarBehavior.js';

export type { TopBarThemePreference } from './AccountMenuPreferences.js';
export { TopBarAccountTrigger, type TopBarAccountTriggerProps } from './TopBarAccountTrigger.js';
export type { ActiveOverflowNavSection as ActiveOverflowNavSectionInfo } from './topBarRouteContext.js';

export interface TopBarAccountMenuProps {
  readonly disclosureMenuId: string;
  readonly accountDropdownRef: React.RefObject<HTMLElement | null>;
  readonly isMobileViewport?: boolean;
  readonly pathname: string;
  readonly isSignedInMember: boolean;
  readonly isInviteViewer: boolean;
  readonly showInviteSignIn: boolean;
  readonly canShowTopBarShare: boolean;
  readonly canInviteFamily?: boolean | undefined;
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
  readonly shouldRestoreMobileAccountFocus?: (() => boolean) | undefined;
  readonly onOpenShareModal: (mode: 'archive' | 'page') => void;
  readonly onOpenCalendarModal?: (() => void) | undefined;
  readonly calendarMenuLabel?: string | undefined;
  readonly onOpenPodcastModal?: (() => void) | undefined;
  readonly pwaInstallMode?: PwaInstallMode | undefined;
  readonly onInstallApp?: (() => void) | undefined;
  readonly onOpenIosInstallGuide?: (() => void) | undefined;
  readonly onTopBarShare: () => void;
  readonly onOpenSignIn: () => void;
  readonly onOpenSources: () => void;
  readonly onOpenGuide: () => void;
  readonly onOpenChecklist: () => void;
  readonly onOpenShortcuts: () => void;
  readonly onResetOnboarding: () => void;
  readonly onLogout: () => void;
}

export const TopBarAccountMenu: React.FC<TopBarAccountMenuProps> = (props) => {
  const {
    disclosureMenuId,
    accountDropdownRef,
    isMobileViewport = false,
    isSignedInMember,
    canViewResearchQueue = false,
    openResearchCount = null,
    discussionsAvailable = false,
    researchEmailOptOut = null,
    researchPreferencesLoading = false,
    calendarMenuLabel = 'Subscribe to Calendar',
  } = props;

  const pwaInstall = usePwaInstallPrompt();
  const effectiveInstallMode = props.pwaInstallMode ?? pwaInstall.installMode;
  const effectiveOnInstallApp =
    props.onInstallApp ??
    (effectiveInstallMode === 'native'
      ? () => {
          void pwaInstall.promptInstall();
        }
      : effectiveInstallMode === 'ios'
        ? props.onOpenIosInstallGuide
        : undefined);

  useDialogFocusTrap({
    open: isMobileViewport,
    onClose: props.onCloseAccount,
    containerRef: accountDropdownRef,
    shouldRestoreFocus: props.shouldRestoreMobileAccountFocus,
  });

  useEffect(() => {
    const panel = accountDropdownRef.current;
    if (!panel || (document.activeElement && panel.contains(document.activeElement))) {
      return;
    }
    getVisibleMenuControls(panel)[0]?.focus({ preventScroll: true });
  }, [accountDropdownRef]);

  const menuClassName = joinClasses(
    cx(wikiChromeStyles, 'topbar-account-menu'),
    cx(topBarStyles, 'topbar-disclosure-panel')
  );
  const menuLabel = isSignedInMember ? 'Account options' : 'Archive menu';
  const menuChildren = (
    <>
      <AccountMenuHeader
        isSignedInMember={isSignedInMember}
        isInviteViewer={props.isInviteViewer}
        memberLabel={props.memberLabel}
        session={props.session}
      />

      <ul className={cx(topBarStyles, 'topbar-disclosure-list')}>
        <AccountShareAndSignInItems
          isSignedInMember={isSignedInMember}
          canShowTopBarShare={props.canShowTopBarShare}
          canInviteFamily={props.canInviteFamily}
          isShareableSubpage={props.isShareableSubpage}
          showInviteSignIn={props.showInviteSignIn}
          onCloseAccount={props.onCloseAccount}
          onOpenShareModal={props.onOpenShareModal}
          onTopBarShare={props.onTopBarShare}
          onOpenSignIn={props.onOpenSignIn}
        />

        <AccountSubscribeItems
          calendarMenuLabel={calendarMenuLabel}
          onCloseAccount={props.onCloseAccount}
          onOpenCalendarModal={props.onOpenCalendarModal}
          onOpenPodcastModal={props.onOpenPodcastModal}
        />

        <AccountInstallAppItem
          installMode={effectiveInstallMode}
          onCloseAccount={props.onCloseAccount}
          onInstallApp={effectiveOnInstallApp}
        />

        <AccountMobileNavItems
          pathname={props.pathname}
          navPluginRoutes={props.navPluginRoutes}
          onOpenSources={props.onOpenSources}
          onCloseAccount={props.onCloseAccount}
        />

        {props.hasOnboarding && (
          <MobileGuideMenuSection
            onOpenGuide={props.onOpenGuide}
            onOpenChecklist={props.onOpenChecklist}
            onOpenShortcuts={props.onOpenShortcuts}
            onResetOnboarding={props.onResetOnboarding}
          />
        )}

        <AccountAdminLinks
          pathname={props.pathname}
          isSignedInMember={isSignedInMember}
          capabilities={props.capabilities}
          canViewResearchQueue={canViewResearchQueue}
          openResearchCount={openResearchCount}
          onCloseAccount={props.onCloseAccount}
        />

        <ResearchEmailPreferencesGroup
          isSignedInMember={isSignedInMember}
          discussionsAvailable={discussionsAvailable}
          researchEmailOptOut={researchEmailOptOut}
          loading={researchPreferencesLoading}
          onToggle={props.onToggleResearchEmailNotifications}
        />

        {isSignedInMember && <PluginSlot name="topBarAccountPreferences" as="fragment" />}

        <AppearanceRadioGroup
          preference={props.preference}
          systemTheme={props.systemTheme}
          setPreference={props.setPreference}
        />

        <KeyboardPreferencesGroup
          singleKeyShortcutsEnabled={props.singleKeyShortcutsEnabled}
          setSingleKeyShortcutsEnabled={props.setSingleKeyShortcutsEnabled}
        />

        <AccountSignOutItem
          isSignedInMember={isSignedInMember}
          hasLogout={props.hasLogout}
          signingOut={props.signingOut}
          onLogout={props.onLogout}
        />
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
