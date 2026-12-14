import type { Person, Place } from '@kinloom/core';
import React, { createContext, Suspense, useCallback, useContext, useId, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useArchiveUi } from '../context/ArchiveUiContext.js';
import { useOptionalOnboarding } from '../context/onboardingContextCore.js';
import { useThemePreference } from '../hooks/useThemePreference.js';
import { isRedactedLivingPlaceholder } from '../lib/archivalTreeModel.js';
import { cx } from '../lib/cx.js';
import { isPluginNavRouteActive, selectVisiblePluginNavRoutes } from '../lib/pluginNav.js';
import { trackedImport } from '../lib/trackedImport.js';
import { KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import { useKinloomPlugins } from '../plugins/PluginContext.js';
import type { KinloomUiPluginRoute } from '../plugins/types.js';
import controlStyles from '../styles/Controls.module.css';
import topBarStyles from './ExplorerTopBar.module.css';
import { lazyImport } from './lazyImport.js';
import { TopBarCenterActions } from './topBar/TopBarCenterActions.js';
import { TopBarGuideTrigger } from './topBar/TopBarGuideTrigger.js';
import { CanvasRevealIcon } from './topBar/TopBarIcons.js';
import { TopBarPrimaryNav } from './topBar/TopBarPrimaryNav.js';
import { useCompactDesktopViewport } from './topBar/useTopBarBehavior.js';
import {
  createTopBarActions,
  useTopBarChromeEffects,
  useTopBarMenuState,
} from './topBar/useTopBarController.js';

const LazyShareInviteModal = lazyImport(async () => {
  const module = await import('./ShareInviteModal.js');
  return { default: module.ShareInviteModal };
});
const LazySubscribeCalendarModal = lazyImport(async () => {
  const module = await import('./SubscribeCalendarModal.js');
  return { default: module.SubscribeCalendarModal };
});
const LazySubscribePodcastModal = lazyImport(async () => {
  const module = await import('./SubscribePodcastModal.js');
  return { default: module.SubscribePodcastModal };
});
const LazySignInModal = lazyImport(async () => {
  const module = await import('./wiki/SignInModal.js');
  return { default: module.SignInModal };
});
const loadTopBarAccountMenu = () => import('./topBar/TopBarAccountMenu.js');
const LazyTopBarAccountMenu = lazyImport(async () => {
  const module = await loadTopBarAccountMenu();
  return { default: module.TopBarAccountMenu };
});
const loadTopBarGuideMenu = () => import('./topBar/TopBarGuideMenu.js');
const LazyTopBarGuideMenuPanel = lazyImport(async () => {
  const module = await loadTopBarGuideMenu();
  return { default: module.TopBarGuideMenuPanel };
});

let globalSearchModalPreloaded = false;
function preloadGlobalSearchModalOnce(): void {
  if (globalSearchModalPreloaded) {
    return;
  }
  globalSearchModalPreloaded = true;
  void trackedImport(() => import('./GlobalSearchModal.js'));
}

let topBarAccountMenuPreloaded = false;
function preloadTopBarAccountMenuOnce(): void {
  if (topBarAccountMenuPreloaded) {
    return;
  }
  topBarAccountMenuPreloaded = true;
  void trackedImport(loadTopBarAccountMenu);
}

let topBarGuideMenuPreloaded = false;
function preloadTopBarGuideMenuOnce(): void {
  if (topBarGuideMenuPreloaded) {
    return;
  }
  topBarGuideMenuPreloaded = true;
  void trackedImport(loadTopBarGuideMenu);
}

function isSearchTriggerTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  const btn = target.closest('button');
  if (!btn) {
    return false;
  }
  return (
    btn.classList.contains('nav-search-btn') ||
    btn.getAttribute('aria-keyshortcuts')?.includes('/') === true ||
    btn.getAttribute('aria-label') === KINLOOM_VOCABULARY.nav.searchAria ||
    btn.getAttribute('aria-label') === KINLOOM_VOCABULARY.nav.searchDesktop
  );
}

export interface ActiveOverflowNavSection {
  readonly id: string;
  readonly label: string;
  readonly inDesktopAccountMenu: boolean;
}

const STATIC_OVERFLOW_SECTIONS: Record<string, ActiveOverflowNavSection> = {
  '/evidence': { id: 'evidence', label: KINLOOM_VOCABULARY.nav.evidence, inDesktopAccountMenu: false },
  '/kinship': { id: 'kinship', label: KINLOOM_VOCABULARY.nav.kinship, inDesktopAccountMenu: false },
  '/changes': { id: 'changes', label: KINLOOM_VOCABULARY.nav.recentChanges, inDesktopAccountMenu: true },
  '/admin': { id: 'admin', label: KINLOOM_VOCABULARY.nav.siteSettings, inDesktopAccountMenu: true },
};

export function resolveOverflowNavSection(
  pathname: string,
  navPluginRoutes: readonly (Pick<KinloomUiPluginRoute, 'path' | 'navLabel' | 'navMatchPrefix'> & {
    readonly pluginId: string;
  })[]
): ActiveOverflowNavSection | null {
  const staticMatch = STATIC_OVERFLOW_SECTIONS[pathname];
  if (staticMatch) {
    return staticMatch;
  }
  const activePlugin = navPluginRoutes.find((route) => isPluginNavRouteActive(route, pathname));
  if (activePlugin) {
    return {
      id: `plugin:${activePlugin.pluginId}:${activePlugin.path}`,
      label: activePlugin.navLabel ?? activePlugin.pluginId,
      inDesktopAccountMenu: false,
    };
  }
  return null;
}

export interface ExplorerTopBarProps {
  readonly canvasChromeCollapsible?: boolean;
}

export const ShellSkipLinkContext = createContext(false);

export const SkipToContentLink: React.FC = () => (
  // biome-ignore lint/a11y/useValidAnchor: skip-to-content landmark anchor
  <a
    href="#main-content"
    className={cx(controlStyles, 'skip-to-content')}
    onClick={() => {
      const target = document.getElementById('main-content');
      if (target) {
        if (!target.hasAttribute('tabindex')) {
          target.setAttribute('tabindex', '-1');
        }
        target.focus();
      }
    }}
  >
    Skip to content
  </a>
);

const PivotTrailStrip: React.FC<{
  readonly pivotTrail: readonly { slug: string; name: string }[];
  readonly pathname: string;
}> = ({ pivotTrail, pathname }) => {
  if (pivotTrail.length <= 1 || !pathname.startsWith('/person/')) {
    return null;
  }
  return (
    <div className={cx(topBarStyles, 'topbar-right')}>
      <nav className={cx(topBarStyles, 'breadcrumb-strip')} aria-label="Recent pivot trail">
        <span>Trail:</span>
        {pivotTrail.slice(-3).map((c, idx) => (
          <React.Fragment key={c.slug}>
            {idx > 0 && <span>→</span>}
            <Link to={`/person/${c.slug}`}>{c.name}</Link>
          </React.Fragment>
        ))}
      </nav>
    </div>
  );
};

function hasActiveTopBarOverlay(params: {
  menus: ReturnType<typeof useTopBarMenuState>;
  ui: ReturnType<typeof useArchiveUi>;
  onboarding: ReturnType<typeof useOptionalOnboarding>;
}): boolean {
  const { menus, ui, onboarding } = params;
  return Boolean(
    menus.accountOpen ||
      menus.guideOpen ||
      menus.moreOpen ||
      menus.chapterPickerOpen ||
      menus.signInOpen ||
      menus.shareModalMode !== null ||
      menus.calendarModalOpen ||
      menus.podcastModalOpen ||
      ui.searchOpen ||
      ui.sourceReader !== null ||
      ui.sourceInspector !== null ||
      onboarding?.tutorialModalOpen ||
      onboarding?.shortcutsDialogOpen
  );
}

function decodeRouteSlug(rawSlug: string): string | null {
  try {
    return decodeURIComponent(rawSlug);
  } catch {
    return null;
  }
}

export function resolveSharePageContext(
  shareModalMode: 'archive' | 'page' | null,
  pathname: string,
  search: string,
  peopleBySlug: ReadonlyMap<string, Person>,
  placesBySlug: ReadonlyMap<string, Place>,
  peopleById?: ReadonlyMap<string, Person>
): { readonly targetPath: string; readonly pageTitle?: string; readonly isLiving: boolean } {
  if (shareModalMode !== 'page') {
    return { targetPath: '/', isLiving: false };
  }
  const targetPath = `${pathname}${search}`;
  const personMatch = /^\/person\/([^/]+)\/?$/.exec(pathname);
  if (personMatch?.[1]) {
    const slug = decodeRouteSlug(personMatch[1]);
    const person = slug ? peopleBySlug.get(slug) : undefined;
    if (person) {
      return { targetPath, pageTitle: person.full_name, isLiving: Boolean(person.is_living) };
    }
    return { targetPath, isLiving: false };
  }
  const placeMatch = /^\/place\/([^/]+)\/?$/.exec(pathname);
  if (placeMatch?.[1]) {
    const slug = decodeRouteSlug(placeMatch[1]);
    const place = slug ? placesBySlug.get(slug) : undefined;
    if (place) {
      return { targetPath, pageTitle: place.full_name, isLiving: false };
    }
    return { targetPath, isLiving: false };
  }
  if (/^\/kinship\/?$/.test(pathname)) {
    const params = new URLSearchParams(search);
    const fromParam = params.get('from')?.trim() ?? '';
    const toParam = params.get('to')?.trim() ?? '';
    const resolvePerson = (key: string): Person | undefined =>
      key ? (peopleBySlug.get(key) ?? peopleById?.get(key)) : undefined;
    const personA = resolvePerson(fromParam);
    const personB = resolvePerson(toParam);
    const isLiving = Boolean(
      personA?.is_living ||
        personB?.is_living ||
        (personA && isRedactedLivingPlaceholder(personA)) ||
        (personB && isRedactedLivingPlaceholder(personB))
    );
    const pageTitle =
      !isLiving && personA && personB
        ? `${personA.full_name} & ${personB.full_name} — ${KINLOOM_VOCABULARY.kinship.heading}`
        : KINLOOM_VOCABULARY.kinship.heading;
    return { targetPath, pageTitle, isLiving };
  }
  if (/^\/books\/?$/.test(pathname)) {
    return { targetPath, pageTitle: 'Family Book', isLiving: false };
  }
  return { targetPath, isLiving: false };
}

const TopBarOverlaysAndModals: React.FC<{
  readonly canvasChromeCollapsible: boolean;
  readonly isMobileViewport: boolean;
  readonly effectiveHidden: boolean;
  readonly accountOpen: boolean;
  readonly accountMenuNode: React.ReactNode;
  readonly isInviteViewer: boolean;
  readonly signInOpen: boolean;
  readonly inviteLabel: string | null | undefined;
  readonly shareModalMode: 'archive' | 'page' | null;
  readonly shareTargetPath: string;
  readonly calendarModalOpen: boolean;
  readonly podcastModalOpen: boolean;
  readonly sharePageTitle?: string | undefined;
  readonly shareIsLiving?: boolean | undefined;
  readonly onRevealNav: () => void;
  readonly onDismissScrim: () => void;
  readonly onCloseSignIn: () => void;
  readonly onCloseShare: () => void;
  readonly onCloseCalendar: () => void;
  readonly onClosePodcast: () => void;
  readonly onRequestCalendarSignIn?: (() => void) | undefined;
  readonly onRequestPodcastSignIn?: (() => void) | undefined;
}> = ({
  canvasChromeCollapsible,
  isMobileViewport,
  effectiveHidden,
  accountOpen,
  accountMenuNode,
  isInviteViewer,
  signInOpen,
  inviteLabel,
  shareModalMode,
  shareTargetPath,
  calendarModalOpen,
  podcastModalOpen,
  sharePageTitle,
  shareIsLiving,
  onRevealNav,
  onDismissScrim,
  onCloseSignIn,
  onCloseShare,
  onCloseCalendar,
  onClosePodcast,
  onRequestCalendarSignIn,
  onRequestPodcastSignIn,
}) => (
  <>
    {canvasChromeCollapsible && isMobileViewport && effectiveHidden && (
      <button
        type="button"
        className={cx(topBarStyles, 'topbar-canvas-reveal-btn')}
        data-testid="canvas-reveal-nav-btn"
        aria-label="Show navigation"
        title="Show navigation"
        onClick={onRevealNav}
      >
        <CanvasRevealIcon />
      </button>
    )}
    {accountOpen && (
      <div
        className={cx(topBarStyles, 'topbar-mobile-scrim')}
        aria-hidden="true"
        data-testid="mobile-menu-scrim"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onDismissScrim();
        }}
      />
    )}
    {isMobileViewport && accountMenuNode}
    <Suspense fallback={null}>
      {isInviteViewer && signInOpen && (
        <LazySignInModal open={signInOpen} inviteLabel={inviteLabel ?? undefined} onClose={onCloseSignIn} />
      )}
      {shareModalMode !== null && (
        <LazyShareInviteModal
          open={true}
          mode={shareModalMode}
          targetPath={shareTargetPath}
          pageTitle={sharePageTitle}
          isLiving={shareIsLiving}
          onClose={onCloseShare}
        />
      )}
      {calendarModalOpen && (
        <LazySubscribeCalendarModal
          open={true}
          onClose={onCloseCalendar}
          onRequestSignIn={isInviteViewer ? onRequestCalendarSignIn : undefined}
        />
      )}
      {podcastModalOpen && (
        <LazySubscribePodcastModal
          open={true}
          onClose={onClosePodcast}
          onRequestSignIn={isInviteViewer ? onRequestPodcastSignIn : undefined}
        />
      )}
    </Suspense>
  </>
);

function deriveTopBarSessionState(params: {
  session: ReturnType<typeof useArchiveData>['session'];
  bundle: ReturnType<typeof useArchiveData>['bundle'];
  dataSource: ReturnType<typeof useArchiveData>['dataSource'];
  pathname: string;
  inviteBannerVisible: boolean;
}) {
  const isSignedInMember = Boolean(params.session?.authenticated && params.session.principal_kind === 'user');
  const isInviteViewer = Boolean(params.session && params.session.principal_kind === 'invite_viewer');
  const isShareableSubpage = params.pathname !== '/' && !params.pathname.startsWith('/admin');
  const memberLabel = params.session?.displayName || params.session?.email || 'Member';
  const canShowTopBarShare = isSignedInMember || params.bundle?.meta.build_mode !== 'private';
  const supportsCalendarFeeds = Boolean(params.dataSource.getCalendarToken);
  const supportsPodcastFeeds = Boolean(params.dataSource.getPodcastToken);
  const canOpenCalendar = Boolean(params.bundle) || supportsCalendarFeeds;
  const showInviteSignIn = isInviteViewer && !params.inviteBannerVisible;
  return {
    isSignedInMember,
    isInviteViewer,
    isShareableSubpage,
    memberLabel,
    canShowTopBarShare,
    supportsCalendarFeeds,
    supportsPodcastFeeds,
    canOpenCalendar,
    showInviteSignIn,
  };
}

export const ExplorerTopBar: React.FC<ExplorerTopBarProps> = ({ canvasChromeCollapsible = false }) => {
  const {
    siteConfig,
    bundle,
    peopleById,
    peopleBySlug,
    placesBySlug,
    featuredDocumentId,
    capabilities,
    session,
    dataSource,
    signOut,
    signingOut,
  } = useArchiveData();
  const hasShellSkipLink = useContext(ShellSkipLinkContext);
  const ui = useArchiveUi();
  const onboarding = useOptionalOnboarding();
  const { preference, systemTheme, isDark, setPreference, toggleQuickTheme } = useThemePreference();
  const { routes: pluginRoutes } = useKinloomPlugins();
  const location = useLocation();
  const navigate = useNavigate();

  const disclosureMenuId = useId();
  const guideMenuId = useId();
  const moreMenuId = useId();
  const [headerFocused, setHeaderFocused] = useState(false);

  const navPluginRoutes = selectVisiblePluginNavRoutes(pluginRoutes, session, capabilities);
  const navOverflowKey = `primary:${navPluginRoutes.map((route) => route.path).join('|')}`;
  const completedChapterIds = useMemo(
    () => new Set(onboarding?.state.completed_chapter_ids ?? []),
    [onboarding?.state.completed_chapter_ids]
  );

  const menus = useTopBarMenuState(location.pathname, navOverflowKey, setHeaderFocused);
  const isCompactDesktop = useCompactDesktopViewport();
  const isOverlayOrMenuOpen = hasActiveTopBarOverlay({ menus, ui, onboarding });

  const { headerRef, navLinksRef, effectiveHidden, setTopbarHidden } = useTopBarChromeEffects({
    canvasChromeCollapsible,
    pathname: location.pathname,
    navOverflowKey,
    isOverlayOrMenuOpen,
    setHeaderFocused,
    setIsMobileViewport: menus.setIsMobileViewport,
    headerFocused,
  });

  const handleHeaderPreloadSearch = useCallback((event: React.SyntheticEvent<HTMLElement>) => {
    if (isSearchTriggerTarget(event.target)) {
      preloadGlobalSearchModalOnce();
    }
  }, []);

  const activeOverflowSection = resolveOverflowNavSection(location.pathname, navPluginRoutes);
  const {
    isSignedInMember,
    isInviteViewer,
    isShareableSubpage,
    memberLabel,
    canShowTopBarShare,
    supportsCalendarFeeds,
    supportsPodcastFeeds,
    canOpenCalendar,
    showInviteSignIn,
  } = deriveTopBarSessionState({
    session,
    bundle,
    dataSource,
    pathname: location.pathname,
    inviteBannerVisible: ui.inviteBannerVisible,
  });

  const actions = createTopBarActions({
    closeAllMenus: menus.closeAllMenus,
    setAccountOpen: menus.setAccountOpen,
    setChapterPickerOpen: menus.setChapterPickerOpen,
    setShareModalMode: menus.setShareModalMode,
    isShareableSubpage,
    featuredDocumentId,
    openSourceReader: ui.openSourceReader,
    onboarding,
    location,
    navigate,
    hasLogout: Boolean(dataSource.logout),
    sendSignOut: signOut,
  });

  const accountMenuNode = menus.accountOpen ? (
    <Suspense fallback={null}>
      <LazyTopBarAccountMenu
        disclosureMenuId={disclosureMenuId}
        accountDropdownRef={menus.accountDropdownRef}
        isMobileViewport={menus.isMobileViewport}
        pathname={location.pathname}
        isSignedInMember={isSignedInMember}
        isInviteViewer={isInviteViewer}
        showInviteSignIn={showInviteSignIn}
        canShowTopBarShare={canShowTopBarShare}
        isShareableSubpage={isShareableSubpage}
        memberLabel={memberLabel}
        session={session}
        capabilities={capabilities}
        hasLogout={Boolean(dataSource.logout)}
        signingOut={signingOut}
        hasOnboarding={Boolean(onboarding)}
        navPluginRoutes={navPluginRoutes}
        preference={preference}
        systemTheme={systemTheme}
        setPreference={setPreference}
        singleKeyShortcutsEnabled={ui.singleKeyShortcutsEnabled}
        setSingleKeyShortcutsEnabled={ui.setSingleKeyShortcutsEnabled}
        onCloseAccount={menus.closeAccount}
        onOpenShareModal={menus.setShareModalMode}
        onOpenCalendarModal={canOpenCalendar ? () => menus.setCalendarModalOpen(true) : undefined}
        calendarMenuLabel={supportsCalendarFeeds ? 'Subscribe to Calendar' : 'Export Calendar (.ics)'}
        onOpenPodcastModal={supportsPodcastFeeds ? () => menus.setPodcastModalOpen(true) : undefined}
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
    <TopBarGuideTrigger
      guideMenuId={guideMenuId}
      guideOpen={menus.guideOpen}
      totalCount={onboarding.tutorialCatalog.totalCount}
      completedCount={onboarding.tutorialCatalog.completedCount}
      guideMenuRef={menus.guideMenuRef}
      guideTriggerRef={menus.guideTriggerRef}
      onPreloadGuideMenu={() => {
        preloadTopBarGuideMenuOnce();
        onboarding.ensureTutorialCatalogLoaded();
      }}
      onToggleGuide={() => {
        preloadTopBarGuideMenuOnce();
        menus.setAccountOpen(false);
        menus.setMoreOpen(false);
        menus.setChapterPickerOpen(false);
        const nextOpen = !menus.guideOpen;
        if (nextOpen) {
          onboarding.ensureTutorialCatalogLoaded();
        }
        menus.setGuideOpen(nextOpen);
      }}
      guideMenuPanelNode={
        menus.guideOpen ? (
          <Suspense fallback={null}>
            <LazyTopBarGuideMenuPanel
              onboarding={onboarding}
              guideMenuId={guideMenuId}
              chapterPickerOpen={menus.chapterPickerOpen}
              completedChapterIds={completedChapterIds}
              guideDropdownRef={menus.guideDropdownRef}
              onToggleChapterPicker={() => menus.setChapterPickerOpen((open) => !open)}
              onOpenGuideDialog={actions.handleOpenGuideDialog}
              onOpenChecklist={actions.handleOpenChecklist}
              onOpenShortcuts={actions.handleOpenShortcuts}
              onResetOnboarding={actions.handleResetOnboarding}
            />
          </Suspense>
        ) : null
      }
    />
  ) : null;

  const sharePageContext = resolveSharePageContext(
    menus.shareModalMode,
    location.pathname,
    location.search,
    peopleBySlug,
    placesBySlug,
    peopleById
  );

  return (
    <>
      {!hasShellSkipLink && <SkipToContentLink />}
      <header
        ref={headerRef}
        data-hidden={effectiveHidden ? 'true' : 'false'}
        className={cx(topBarStyles, 'topbar')}
        onMouseOverCapture={handleHeaderPreloadSearch}
        onFocusCapture={handleHeaderPreloadSearch}
      >
        <TopBarPrimaryNav
          siteTitle={siteConfig.site.title}
          pathname={location.pathname}
          isCompactDesktop={isCompactDesktop}
          canViewRevisions={isSignedInMember}
          navLinksRef={navLinksRef}
          navPluginRoutes={navPluginRoutes}
          moreOpen={menus.moreOpen}
          moreMenuId={moreMenuId}
          moreMenuRef={menus.moreMenuRef}
          moreTriggerRef={menus.moreTriggerRef}
          moreDropdownRef={menus.moreDropdownRef}
          onToggleMore={() => {
            menus.setAccountOpen(false);
            menus.setGuideOpen(false);
            menus.setMoreOpen((open) => !open);
          }}
          onCloseMore={menus.closeMore}
        />

        <TopBarCenterActions
          activeYear={ui.activeYear}
          pathname={location.pathname}
          canShowTopBarShare={canShowTopBarShare}
          topBarShareLabel={isShareableSubpage ? 'Share this page' : 'Invite family'}
          isDark={isDark}
          showInviteSignIn={showInviteSignIn}
          isSignedInMember={isSignedInMember}
          memberLabel={memberLabel}
          accountOpen={menus.accountOpen}
          disclosureMenuId={disclosureMenuId}
          activeOverflowSection={activeOverflowSection}
          isMobileViewport={menus.isMobileViewport}
          accountMenuRef={menus.accountMenuRef}
          accountTriggerRef={menus.accountTriggerRef}
          accountMenuNode={accountMenuNode}
          guideMenuNode={guideMenuNode}
          singleKeyShortcutsEnabled={ui.singleKeyShortcutsEnabled}
          onOpenSources={actions.handleOpenSources}
          onOpenSearch={() => {
            menus.closeAllMenus();
            ui.openSearch();
          }}
          onTopBarShare={actions.handleTopBarShare}
          onToggleQuickTheme={toggleQuickTheme}
          onOpenSignIn={() => menus.setSignInOpen(true)}
          onToggleAccount={(event) => {
            preloadTopBarAccountMenuOnce();
            menus.handleToggleAccount(event);
          }}
          onPreloadAccountMenu={preloadTopBarAccountMenuOnce}
        />

        <PivotTrailStrip pivotTrail={ui.pivotTrail} pathname={location.pathname} />
      </header>

      <TopBarOverlaysAndModals
        canvasChromeCollapsible={canvasChromeCollapsible}
        isMobileViewport={menus.isMobileViewport}
        effectiveHidden={effectiveHidden}
        accountOpen={menus.accountOpen}
        accountMenuNode={accountMenuNode}
        isInviteViewer={isInviteViewer}
        signInOpen={menus.signInOpen}
        inviteLabel={session?.inviteLabel}
        shareModalMode={menus.shareModalMode}
        shareTargetPath={sharePageContext.targetPath}
        sharePageTitle={sharePageContext.pageTitle}
        shareIsLiving={sharePageContext.isLiving}
        calendarModalOpen={menus.calendarModalOpen}
        podcastModalOpen={menus.podcastModalOpen}
        onRevealNav={() => setTopbarHidden(false)}
        onDismissScrim={menus.dismissAccountOutside}
        onCloseSignIn={() => menus.setSignInOpen(false)}
        onCloseShare={() => menus.setShareModalMode(null)}
        onCloseCalendar={() => menus.setCalendarModalOpen(false)}
        onClosePodcast={() => menus.setPodcastModalOpen(false)}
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
};
