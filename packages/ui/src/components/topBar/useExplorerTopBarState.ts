import type React from 'react';
import { useCallback, useContext, useId, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useArchiveUiActions, useArchiveUiState } from '../../context/ArchiveUiContext.js';
import { useDiscussionsClient } from '../../context/DiscussionsClientContext.js';
import { useOptionalOnboarding } from '../../context/OnboardingContext.js';
import { usePwaInstallPrompt } from '../../hooks/usePwaInstallPrompt.js';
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
} from './topBarRouteContext.js';
import { useCompactDesktopViewport } from './useTopBarBehavior.js';
import { createTopBarActions, useTopBarChromeEffects, useTopBarMenuState } from './useTopBarController.js';

export function useExplorerTopBarState(canvasChromeCollapsible: boolean) {
  const { siteConfig, bundle, featuredDocumentId, capabilities, session, dataSource, signOut, signingOut } =
    useArchiveData();
  const hasShellSkipLink = useContext(ShellSkipLinkContext);
  const uiState = useArchiveUiState();
  const uiActions = useArchiveUiActions();
  const discussions = useDiscussionsClient();
  const onboarding = useOptionalOnboarding();
  const pwaInstall = usePwaInstallPrompt();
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
  const isOverlayOrMenuOpen = hasActiveTopBarOverlay({ menus, ui: uiState, onboarding });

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
    capabilities,
    dataSource,
    canonicalUrl: siteConfig.site.canonicalUrl,
    pathname: location.pathname,
    inviteBannerVisible: uiState.inviteBannerVisible,
  });

  const actions = createTopBarActions({
    closeAllMenus: menus.closeAllMenus,
    setAccountOpen: menus.setAccountOpen,
    setChapterPickerOpen: menus.setChapterPickerOpen,
    setShareModalMode: menus.setShareModalMode,
    isShareableSubpage: sessionState.isShareableSubpage,
    featuredDocumentId,
    openSourceReader: uiActions.openSourceReader,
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

  return {
    siteTitle: siteConfig.site.title,
    capabilities,
    session,
    hasLogout: Boolean(dataSource.logout),
    signingOut,
    hasShellSkipLink,
    uiState,
    uiActions,
    discussions,
    onboarding,
    theme,
    pwaInstall,
    pathname: location.pathname,
    search: location.search,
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
  };
}
