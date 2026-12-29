import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Location, NavigateFunction } from 'react-router-dom';
import type { useOptionalOnboarding } from '../../context/OnboardingContext.js';
import { scrollBehaviorForMotion } from '../../hooks/keyboardNav.js';
import { useHorizontalScrollFade } from '../../hooks/useHorizontalScrollFade.js';
import {
  MOBILE_TOPBAR_AUTOHIDE_MAX_WIDTH,
  type TopBarScrollTracker,
  useCanvasChromeCollapse,
  useDropdownMenuDismiss,
  useHeaderFocusTracking,
  useOverlayCloseFocusReset,
  useTopBarHeightSync,
  useTopBarScrollAutoHide,
  useTopBarVisibleOffsetCss,
} from './useTopBarBehavior.js';

function useRouteScopedTopBarHidden(canvasRouteKey: string) {
  const routeKeyRef = useRef(canvasRouteKey);
  useEffect(() => {
    routeKeyRef.current = canvasRouteKey;
  }, [canvasRouteKey]);
  const [state, setState] = useState<{ hidden: boolean; routeKey: string }>({
    hidden: false,
    routeKey: canvasRouteKey,
  });
  const topbarHidden = state.routeKey === canvasRouteKey ? state.hidden : false;
  const setTopbarHidden = useCallback((hidden: boolean) => {
    const routeKey = routeKeyRef.current;
    setState((prev) => (prev.hidden === hidden && prev.routeKey === routeKey ? prev : { hidden, routeKey }));
  }, []);
  return { topbarHidden, setTopbarHidden };
}

export function useTopBarChromeEffects(params: {
  canvasChromeCollapsible: boolean;
  pathname: string;
  navOverflowKey: string;
  isOverlayOrMenuOpen: boolean;
  setHeaderFocused: (focused: boolean) => void;
  setIsMobileViewport: (mobile: boolean) => void;
  headerFocused: boolean;
}) {
  const {
    canvasChromeCollapsible,
    pathname,
    navOverflowKey,
    isOverlayOrMenuOpen,
    setHeaderFocused,
    setIsMobileViewport,
    headerFocused,
  } = params;

  const headerRef = useRef<HTMLElement | null>(null);
  const navLinksRef = useRef<HTMLElement | null>(null);
  const lastInteractionWasKeyboardRef = useRef(false);
  const scrollTrackerRef = useRef<TopBarScrollTracker>({
    lastScrollY: 0,
    directionAnchorY: 0,
    lastDirection: 0,
  });
  const wasOverlayOpenRef = useRef(false);

  const { topbarHidden, setTopbarHidden } = useRouteScopedTopBarHidden(
    `${pathname}:${String(canvasChromeCollapsible)}`
  );
  const effectiveHidden = topbarHidden && !isOverlayOrMenuOpen && !headerFocused;

  useTopBarHeightSync(headerRef);
  useTopBarScrollAutoHide({
    scrollTrackerRef,
    lastInteractionWasKeyboardRef,
    setIsMobileViewport,
    setTopbarHidden,
    setHeaderFocused,
  });
  useTopBarVisibleOffsetCss(effectiveHidden);
  useCanvasChromeCollapse({
    canvasChromeCollapsible,
    effectiveHidden,
    isOverlayOrMenuOpen,
    lastInteractionWasKeyboardRef,
    setHeaderFocused,
    setTopbarHidden,
  });
  useHeaderFocusTracking(headerRef, lastInteractionWasKeyboardRef, setHeaderFocused);
  useOverlayCloseFocusReset({
    isOverlayOrMenuOpen,
    wasOverlayOpenRef,
    scrollTrackerRef,
    headerRef,
    lastInteractionWasKeyboardRef,
    setHeaderFocused,
  });
  useHorizontalScrollFade(navLinksRef, navOverflowKey);

  // biome-ignore lint/correctness/useExhaustiveDependencies: center active mobile nav item on route change
  useEffect(() => {
    const scrollActiveNavLink = (): void => {
      const navEl = navLinksRef.current;
      if (!navEl) {
        return;
      }
      if (navEl.dataset['overflowing'] === 'false' && typeof ResizeObserver === 'function') {
        return;
      }
      const activeLink = navEl.querySelector<HTMLElement>('[aria-current="page"]');
      if (!activeLink || typeof activeLink.scrollIntoView !== 'function') {
        return;
      }
      if (navEl.clientWidth > 0 && navEl.scrollWidth <= navEl.clientWidth + 1) {
        return;
      }
      const navRect = navEl.getBoundingClientRect();
      const linkRect = activeLink.getBoundingClientRect();
      if (
        navRect.width > 0 &&
        linkRect.width > 0 &&
        linkRect.left >= navRect.left &&
        linkRect.right <= navRect.right
      ) {
        return;
      }
      activeLink.scrollIntoView({
        behavior: scrollBehaviorForMotion(),
        block: 'nearest',
        inline: 'center',
      });
    };
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      scrollActiveNavLink();
      return undefined;
    }
    let innerRafId: number | null = null;
    const outerRafId = window.requestAnimationFrame(() => {
      innerRafId = window.requestAnimationFrame(scrollActiveNavLink);
    });
    return (): void => {
      window.cancelAnimationFrame(outerRafId);
      if (innerRafId !== null) {
        window.cancelAnimationFrame(innerRafId);
      }
    };
  }, [pathname, navOverflowKey]);

  return { headerRef, navLinksRef, effectiveHidden, setTopbarHidden };
}

export function useTopBarMenuState(
  pathname: string,
  navOverflowKey: string,
  setHeaderFocused: (focused: boolean) => void
) {
  const [accountOpen, setAccountOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [chapterPickerOpen, setChapterPickerOpen] = useState(false);
  const [signInOpen, setSignInOpen] = useState(false);
  const [shareModalMode, setShareModalMode] = useState<'archive' | 'page' | null>(null);
  const [calendarModalOpen, setCalendarModalOpen] = useState(false);
  const [podcastModalOpen, setPodcastModalOpen] = useState(false);
  const [iosInstallGuideOpen, setIosInstallGuideOpen] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= MOBILE_TOPBAR_AUTOHIDE_MAX_WIDTH : false
  );

  const routeResetKey = `${pathname}:${navOverflowKey}`;
  const [prevRouteResetKey, setPrevRouteResetKey] = useState(routeResetKey);
  if (routeResetKey !== prevRouteResetKey) {
    setPrevRouteResetKey(routeResetKey);
    setAccountOpen(false);
    setGuideOpen(false);
    setMoreOpen(false);
    setChapterPickerOpen(false);
  }

  const accountMenuRef = useRef<HTMLDivElement | null>(null);
  const accountTriggerRef = useRef<HTMLButtonElement | null>(null);
  const accountDropdownRef = useRef<HTMLElement | null>(null);
  const guideMenuRef = useRef<HTMLDivElement | null>(null);
  const guideTriggerRef = useRef<HTMLButtonElement | null>(null);
  const guideDropdownRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const moreTriggerRef = useRef<HTMLButtonElement | null>(null);
  const moreDropdownRef = useRef<HTMLDivElement | null>(null);

  const closeAllMenus = useCallback(() => {
    setAccountOpen(false);
    setGuideOpen(false);
    setMoreOpen(false);
  }, []);

  const skipMobileRestoreFocusRef = useRef(false);

  const closeMore = useCallback(() => setMoreOpen(false), []);
  const closeGuide = useCallback(() => setGuideOpen(false), []);
  const closeAccount = useCallback(() => setAccountOpen(false), []);
  const blurAccountOutside = useCallback(() => {
    accountTriggerRef.current?.blur();
    setHeaderFocused(false);
  }, [setHeaderFocused]);
  const dismissAccountOutside = useCallback(() => {
    skipMobileRestoreFocusRef.current = true;
    setAccountOpen(false);
    blurAccountOutside();
  }, [blurAccountOutside]);
  const shouldRestoreMobileAccountFocus = useCallback((): boolean => {
    if (skipMobileRestoreFocusRef.current) {
      skipMobileRestoreFocusRef.current = false;
      return false;
    }
    return true;
  }, []);

  useDropdownMenuDismiss({
    open: moreOpen,
    onClose: closeMore,
    containerRef: moreMenuRef,
    dropdownRef: moreDropdownRef,
    triggerRef: moreTriggerRef,
  });
  useDropdownMenuDismiss({
    open: guideOpen,
    onClose: closeGuide,
    containerRef: guideMenuRef,
    dropdownRef: guideDropdownRef,
    triggerRef: guideTriggerRef,
    itemSelector: '[role="menuitem"]:not([disabled])',
  });
  useDropdownMenuDismiss({
    open: accountOpen && !isMobileViewport,
    onClose: closeAccount,
    containerRef: accountMenuRef,
    dropdownRef: accountDropdownRef,
    triggerRef: accountTriggerRef,
    preventScrollFocus: true,
    ignoreMobileScrim: true,
    onOutsideDismiss: blurAccountOutside,
  });

  useEffect(() => {
    if (!accountOpen || !isMobileViewport) {
      return undefined;
    }
    const onOutsidePointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Element && target.closest('[data-testid="mobile-menu-scrim"]')) {
        return;
      }
      const inContainer = Boolean(accountMenuRef.current?.contains(target as Node));
      const inDropdown = Boolean(accountDropdownRef.current?.contains(target as Node));
      if (!inContainer && !inDropdown) {
        dismissAccountOutside();
      }
    };
    document.addEventListener('pointerdown', onOutsidePointerDown);
    return (): void => {
      document.removeEventListener('pointerdown', onOutsidePointerDown);
    };
  }, [accountOpen, isMobileViewport, dismissAccountOutside]);

  const handleToggleAccount = (event: React.MouseEvent<HTMLButtonElement>): void => {
    setMoreOpen(false);
    setGuideOpen(false);
    const closing = accountOpen;
    if (closing && event.detail > 0) {
      skipMobileRestoreFocusRef.current = true;
    }
    setAccountOpen(!closing);
    if (closing && event.detail > 0) {
      accountTriggerRef.current?.blur();
      setHeaderFocused(false);
    }
  };

  return {
    accountOpen,
    setAccountOpen,
    guideOpen,
    setGuideOpen,
    moreOpen,
    setMoreOpen,
    chapterPickerOpen,
    setChapterPickerOpen,
    signInOpen,
    setSignInOpen,
    shareModalMode,
    setShareModalMode,
    calendarModalOpen,
    setCalendarModalOpen,
    podcastModalOpen,
    setPodcastModalOpen,
    iosInstallGuideOpen,
    setIosInstallGuideOpen,
    isMobileViewport,
    setIsMobileViewport,
    accountMenuRef,
    accountTriggerRef,
    accountDropdownRef,
    guideMenuRef,
    guideTriggerRef,
    guideDropdownRef,
    moreMenuRef,
    moreTriggerRef,
    moreDropdownRef,
    closeAllMenus,
    closeMore,
    closeAccount,
    shouldRestoreMobileAccountFocus,
    dismissAccountOutside,
    handleToggleAccount,
  };
}

export function createTopBarActions(params: {
  closeAllMenus: () => void;
  setAccountOpen: (open: boolean) => void;
  setChapterPickerOpen: (open: boolean) => void;
  setShareModalMode: (mode: 'archive' | 'page' | null) => void;
  isShareableSubpage: boolean;
  featuredDocumentId: string | null | undefined;
  openSourceReader: (opts: { sourceId: string }) => void;
  onboarding: ReturnType<typeof useOptionalOnboarding>;
  location: Location;
  navigate: NavigateFunction;
  hasLogout: boolean;
  sendSignOut: () => void;
}) {
  const {
    closeAllMenus,
    setAccountOpen,
    setChapterPickerOpen,
    setShareModalMode,
    isShareableSubpage,
    featuredDocumentId,
    openSourceReader,
    onboarding,
    location,
    navigate,
    hasLogout,
    sendSignOut,
  } = params;

  return {
    handleTopBarShare: (): void => {
      closeAllMenus();
      setShareModalMode(isShareableSubpage ? 'page' : 'archive');
    },
    handleOpenSources: (): void => {
      closeAllMenus();
      openSourceReader({ sourceId: featuredDocumentId ?? '' });
    },
    handleOpenChecklist: (): void => {
      closeAllMenus();
      if (!onboarding) return;
      onboarding.reopenChecklist();
      const targetPath = onboarding.role === 'admin' ? '/admin' : '/';
      if (location.pathname !== targetPath) navigate(targetPath);
    },
    handleOpenGuideDialog: (chapterId?: string): void => {
      closeAllMenus();
      setChapterPickerOpen(false);
      onboarding?.openGuide(chapterId);
    },
    handleOpenShortcuts: (): void => {
      closeAllMenus();
      onboarding?.openShortcutsDialog();
    },
    handleResetOnboarding: (): void => {
      closeAllMenus();
      onboarding?.resetProgress();
    },
    handleLogout: (): void => {
      if (!hasLogout) return;
      setAccountOpen(false);
      sendSignOut();
    },
  };
}
