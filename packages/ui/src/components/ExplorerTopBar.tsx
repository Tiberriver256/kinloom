import { createContext, memo, Suspense, useContext } from 'react';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { cx } from '../lib/cx.js';
import topBarStyles from './ExplorerTopBar.module.css';
import { lazyImport } from './lazyImport.js';
import { PivotTrailStrip } from './topBar/PivotTrailStrip.js';
import { SkipToContentLink } from './topBar/SkipToContentLink.js';
import { TopBarCenterActions } from './topBar/TopBarCenterActions.js';
import { TopBarGuideMenu } from './topBar/TopBarGuideMenu.js';
import { TopBarOverlaysAndModals } from './topBar/TopBarOverlaysAndModals.js';
import { TopBarPrimaryNav } from './topBar/TopBarPrimaryNav.js';
import { useExplorerTopBarState } from './topBar/useExplorerTopBarState.js';

export { ShellSkipLinkContext, SkipToContentLink } from './topBar/SkipToContentLink.js';
export { type ActiveOverflowNavSection, resolveOverflowNavSection } from './topBar/topBarRouteContext.js';

/**
 * Provided as `true` by `RoutedAppShell` when the persistent shell `<ExplorerTopBar isShellHost />`
 * is mounted once above `<Routes>`, causing page-level `<ExplorerTopBar />` calls to return `null`
 * with zero hook/observer overhead while preserving standalone page renders in unit tests.
 */
export const ShellTopBarContext = createContext<boolean>(false);

const LazyTopBarAccountMenu = lazyImport(async () => {
  const module = await import('./topBar/TopBarAccountMenu.js');
  return { default: module.TopBarAccountMenu };
});

export interface ExplorerTopBarProps {
  readonly canvasChromeCollapsible?: boolean;
  readonly isShellHost?: boolean;
}

export const ExplorerTopBar = memo<ExplorerTopBarProps>(function ExplorerTopBar({
  canvasChromeCollapsible = false,
  isShellHost = false,
}) {
  const hasShellTopBar = useContext(ShellTopBarContext);
  if (hasShellTopBar && !isShellHost) {
    return null;
  }
  return <ExplorerTopBarContent canvasChromeCollapsible={canvasChromeCollapsible} />;
});

const ExplorerTopBarContent = memo<{ readonly canvasChromeCollapsible: boolean }>(
  function ExplorerTopBarContent({ canvasChromeCollapsible }) {
    const { bundle, dataSource } = useArchiveData();
    const state = useExplorerTopBarState(canvasChromeCollapsible);
    const { menus, uiState, uiActions, discussions, onboarding, theme, chrome, sessionState, actions } =
      state;
    const isPrivateArchive = bundle?.meta.build_mode === 'private';
    const effectiveSupportsCalendarFeeds = isPrivateArchive
      ? Boolean(dataSource.getCalendarToken)
      : sessionState.supportsCalendarFeeds;
    const effectiveSupportsPodcastFeeds = isPrivateArchive
      ? Boolean(dataSource.getPodcastToken)
      : sessionState.supportsPodcastFeeds;
    const effectiveCanOpenCalendar = Boolean(bundle) || effectiveSupportsCalendarFeeds;

    const accountMenuNode = menus.accountOpen ? (
      <Suspense fallback={null}>
        <LazyTopBarAccountMenu
          disclosureMenuId={state.disclosureMenuId}
          accountDropdownRef={menus.accountDropdownRef}
          isMobileViewport={menus.isMobileViewport}
          pathname={state.pathname}
          isSignedInMember={sessionState.isSignedInMember}
          isInviteViewer={sessionState.isInviteViewer}
          showInviteSignIn={sessionState.showInviteSignIn}
          canShowTopBarShare={sessionState.canShowTopBarShare}
          canInviteFamily={sessionState.canInviteFamily}
          isShareableSubpage={sessionState.isShareableSubpage}
          memberLabel={sessionState.memberLabel}
          session={state.session}
          capabilities={state.capabilities}
          canViewResearchQueue={state.canViewResearchQueue}
          openResearchCount={discussions.openResearchCount}
          discussionsAvailable={discussions.isAvailable}
          researchEmailOptOut={discussions.researchEmailOptOut}
          researchPreferencesLoading={discussions.preferencesLoading}
          onToggleResearchEmailNotifications={() => {
            const nextOptOut = !(discussions.researchEmailOptOut ?? false);
            void discussions.updateResearchEmailOptOut(nextOptOut);
          }}
          hasLogout={state.hasLogout}
          signingOut={state.signingOut}
          hasOnboarding={Boolean(onboarding)}
          navPluginRoutes={state.navPluginRoutes}
          preference={theme.preference}
          systemTheme={theme.systemTheme}
          setPreference={theme.setPreference}
          singleKeyShortcutsEnabled={uiState.singleKeyShortcutsEnabled}
          setSingleKeyShortcutsEnabled={uiActions.setSingleKeyShortcutsEnabled}
          onCloseAccount={menus.closeAccount}
          shouldRestoreMobileAccountFocus={menus.shouldRestoreMobileAccountFocus}
          onOpenShareModal={menus.setShareModalMode}
          onOpenCalendarModal={effectiveCanOpenCalendar ? () => menus.setCalendarModalOpen(true) : undefined}
          calendarMenuLabel={
            effectiveSupportsCalendarFeeds ? 'Subscribe to Calendar' : 'Export Calendar (.ics)'
          }
          onOpenPodcastModal={
            effectiveSupportsPodcastFeeds ? () => menus.setPodcastModalOpen(true) : undefined
          }
          onOpenIosInstallGuide={() => menus.setIosInstallGuideOpen(true)}
          onTopBarShare={actions.handleTopBarShare}
          onOpenSignIn={() => {
            menus.setAccountOpen(false);
            menus.setSignInOpen(true);
          }}
          onOpenSources={actions.handleOpenSources}
          onOpenGuide={() => actions.handleOpenGuideDialog()}
          onOpenChecklist={actions.handleOpenChecklist}
          onOpenShortcuts={actions.handleOpenShortcuts}
          onResetOnboarding={actions.handleResetOnboarding}
          onLogout={actions.handleLogout}
        />
      </Suspense>
    ) : null;

    const guideMenuNode = onboarding ? (
      <TopBarGuideMenu
        onboarding={onboarding}
        guideMenuId={state.guideMenuId}
        guideOpen={menus.guideOpen}
        chapterPickerOpen={menus.chapterPickerOpen}
        completedChapterIds={state.completedChapterIds}
        guideMenuRef={menus.guideMenuRef}
        guideTriggerRef={menus.guideTriggerRef}
        guideDropdownRef={menus.guideDropdownRef}
        onToggleGuide={() => {
          menus.setAccountOpen(false);
          menus.setMoreOpen(false);
          menus.setChapterPickerOpen(false);
          const nextOpen = !menus.guideOpen;
          if (nextOpen) {
            onboarding.ensureTutorialCatalogLoaded();
          }
          menus.setGuideOpen(nextOpen);
        }}
        onToggleChapterPicker={() => menus.setChapterPickerOpen((open) => !open)}
        onOpenGuideDialog={actions.handleOpenGuideDialog}
        onOpenChecklist={actions.handleOpenChecklist}
        onOpenShortcuts={actions.handleOpenShortcuts}
        onResetOnboarding={actions.handleResetOnboarding}
      />
    ) : null;

    return (
      <>
        {!state.hasShellSkipLink && <SkipToContentLink />}
        <div
          aria-hidden="true"
          data-testid="topbar-safe-area-shield"
          className={cx(topBarStyles, 'topbar-safe-area-shield')}
        />
        <header
          ref={chrome.headerRef}
          data-hidden={chrome.effectiveHidden ? 'true' : 'false'}
          data-canvas-chrome={canvasChromeCollapsible ? 'collapsible' : undefined}
          className={cx(topBarStyles, 'topbar')}
          onMouseOverCapture={state.handleHeaderPreloadSearch}
          onFocusCapture={state.handleHeaderPreloadSearch}
        >
          <TopBarPrimaryNav
            siteTitle={state.siteTitle}
            pathname={state.pathname}
            isCompactDesktop={state.isCompactDesktop}
            canViewRevisions={sessionState.isSignedInMember}
            canViewResearchQueue={state.canViewResearchQueue}
            openResearchCount={discussions.openResearchCount}
            navLinksRef={chrome.navLinksRef}
            navPluginRoutes={state.navPluginRoutes}
            moreOpen={menus.moreOpen}
            moreMenuId={state.moreMenuId}
            moreMenuRef={menus.moreMenuRef}
            moreTriggerRef={menus.moreTriggerRef}
            moreDropdownRef={menus.moreDropdownRef}
            onToggleMore={() => {
              menus.setAccountOpen(false);
              menus.setGuideOpen(false);
              const nextOpen = !menus.moreOpen;
              menus.setMoreOpen(nextOpen);
              if (nextOpen && state.canViewResearchQueue) {
                void discussions.refreshOpenResearchCount();
              }
            }}
            onCloseMore={menus.closeMore}
          />

          <TopBarCenterActions
            pathname={state.pathname}
            canShowTopBarShare={sessionState.canShowTopBarShare}
            topBarShareLabel={sessionState.topBarShareLabel}
            isDark={theme.isDark}
            showInviteSignIn={sessionState.showInviteSignIn}
            isSignedInMember={sessionState.isSignedInMember}
            memberLabel={sessionState.memberLabel}
            accountOpen={menus.accountOpen}
            disclosureMenuId={state.disclosureMenuId}
            activeOverflowSection={state.activeOverflowSection}
            isMobileViewport={menus.isMobileViewport}
            accountMenuRef={menus.accountMenuRef}
            accountTriggerRef={menus.accountTriggerRef}
            accountMenuNode={accountMenuNode}
            guideMenuNode={guideMenuNode}
            singleKeyShortcutsEnabled={uiState.singleKeyShortcutsEnabled}
            onOpenSearch={() => {
              menus.closeAllMenus();
              uiActions.openSearch();
            }}
            onTopBarShare={actions.handleTopBarShare}
            onToggleQuickTheme={theme.toggleQuickTheme}
            onOpenSignIn={() => menus.setSignInOpen(true)}
            onToggleAccount={state.handleToggleAccountWithPrefs}
          />

          <PivotTrailStrip pivotTrail={uiState.pivotTrail} pathname={state.pathname} />
        </header>
        {!canvasChromeCollapsible && <div aria-hidden="true" className={cx(topBarStyles, 'topbar-spacer')} />}

        <TopBarOverlaysAndModals
          canvasChromeCollapsible={canvasChromeCollapsible}
          isMobileViewport={menus.isMobileViewport}
          effectiveHidden={chrome.effectiveHidden}
          accountOpen={menus.accountOpen}
          accountMenuNode={accountMenuNode}
          isInviteViewer={sessionState.isInviteViewer}
          signInOpen={menus.signInOpen}
          inviteLabel={state.session?.inviteLabel}
          shareModalMode={menus.shareModalMode}
          sharePathname={state.pathname}
          shareSearch={state.search}
          calendarModalOpen={menus.calendarModalOpen}
          podcastModalOpen={menus.podcastModalOpen}
          iosInstallGuideOpen={menus.iosInstallGuideOpen}
          siteTitle={state.siteTitle}
          onRevealNav={() => chrome.setTopbarHidden(false)}
          onDismissScrim={menus.dismissAccountOutside}
          onCloseSignIn={() => menus.setSignInOpen(false)}
          onCloseShare={() => menus.setShareModalMode(null)}
          onCloseCalendar={() => menus.setCalendarModalOpen(false)}
          onClosePodcast={() => menus.setPodcastModalOpen(false)}
          onCloseIosInstallGuide={() => menus.setIosInstallGuideOpen(false)}
          onRequestCalendarSignIn={() => {
            menus.setCalendarModalOpen(false);
            menus.setSignInOpen(true);
          }}
          onRequestPodcastSignIn={() => {
            menus.setPodcastModalOpen(false);
            menus.setSignInOpen(true);
          }}
        />
      </>
    );
  }
);
