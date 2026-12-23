import type React from 'react';
import { useCallback, useContext, useId, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useArchiveUi } from '../../context/ArchiveUiContext.js';
import { useDiscussionsClient } from '../../context/DiscussionsClientContext.js';
import { useOptionalOnboarding } from '../../context/OnboardingContext.js';
import { useThemePreference } from '../../hooks/useThemePreference.js';
import { selectVisiblePluginNavRoutes } from '../../lib/pluginNav.js';
import { useKinloomPlugins } from '../../plugins/PluginContext.js';
import { ShellSkipLinkContext } from './SkipToContentLink.js';
import {
  deriveTopBarSessionState,
  hasActiveTopBarOverlay,
  isSearchTriggerTarget,
  preloadGlobalSearchModalOnce,
  resolveOverflowNavSection,
  resolveSharePageContext,
} from './topBarRouteContext.js';
import { useCompactDesktopViewport } from './useTopBarBehavior.js';
import { createTopBarActions, useTopBarChromeEffects, useTopBarMenuState } from './useTopBarController.js';

export function useExplorerTopBarState(canvasChromeCollapsible: boolean) {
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
  const discussions = useDiscussionsClient();
  const onboarding = useOptionalOnboarding();
  const theme = useThemePreference();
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

  const chrome = useTopBarChromeEffects({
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
  const sessionState = deriveTopBarSessionState({
    session,
    bundle,
    dataSource,
    canonicalUrl: siteConfig.site.canonicalUrl,
    pathname: location.pathname,
    inviteBannerVisible: ui.inviteBannerVisible,
  });

  const actions = createTopBarActions({
    closeAllMenus: menus.closeAllMenus,
    setAccountOpen: menus.setAccountOpen,
    setChapterPickerOpen: menus.setChapterPickerOpen,
    setShareModalMode: menus.setShareModalMode,
    isShareableSubpage: sessionState.isShareableSubpage,
    featuredDocumentId,
    openSourceReader: ui.openSourceReader,
    onboarding,
    location,
    navigate,
    hasLogout: Boolean(dataSource.logout),
    sendSignOut: signOut,
  });

  const canViewResearchQueue = Boolean(
    discussions.isAvailable &&
      sessionState.isSignedInMember &&
      (session?.role === 'editor' || session?.role === 'admin')
  );

  const handleToggleAccountWithPrefs = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      const opening = !menus.accountOpen;
      menus.handleToggleAccount(event);
      if (opening && discussions.isAvailable && sessionState.isSignedInMember) {
        void discussions.refreshResearchPreferences();
        if (canViewResearchQueue) {
          void discussions.refreshOpenResearchCount();
        }
      }
    },
    [canViewResearchQueue, discussions, menus, sessionState.isSignedInMember]
  );

  const sharePageContext = resolveSharePageContext({
    shareModalMode: menus.shareModalMode,
    pathname: location.pathname,
    search: location.search,
    peopleBySlug,
    placesBySlug,
    peopleById,
  });

  return {
    siteTitle: siteConfig.site.title,
    capabilities,
    session,
    hasLogout: Boolean(dataSource.logout),
    signingOut,
    hasShellSkipLink,
    ui,
    discussions,
    onboarding,
    theme,
    pathname: location.pathname,
    disclosureMenuId,
    guideMenuId,
    moreMenuId,
    navPluginRoutes,
    completedChapterIds,
    menus,
    isCompactDesktop,
    chrome,
    handleHeaderPreloadSearch,
    activeOverflowSection,
    sessionState,
    actions,
    canViewResearchQueue,
    handleToggleAccountWithPrefs,
    sharePageContext,
  };
}
