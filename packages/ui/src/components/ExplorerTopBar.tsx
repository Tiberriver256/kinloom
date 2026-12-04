import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useArchiveUi } from '../context/ArchiveUiContext.js';
import { useOptionalOnboarding } from '../context/OnboardingContext.js';
import { scrollBehaviorForMotion } from '../hooks/keyboardNav.js';
import { useHorizontalScrollFade } from '../hooks/useHorizontalScrollFade.js';
import { useThemePreference } from '../hooks/useThemePreference.js';
import { cx, joinClasses } from '../lib/cx.js';
import { isPluginNavRouteActive, selectVisiblePluginNavRoutes } from '../lib/pluginNav.js';
import { KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import { AuthSessionActorContext } from '../machines/authSessionMachine.js';
import { PluginSlot, useKinloomPlugins } from '../plugins/PluginContext.js';
import type { KinloomUiPluginRoute } from '../plugins/types.js';
import controlStyles from '../styles/Controls.module.css';
import { initialsOf } from './Atoms.js';
import topBarStyles from './ExplorerTopBar.module.css';
import { ShareInviteModal } from './ShareInviteModal.js';
import { SignInModal } from './wiki/SignInModal.js';
import wikiChromeStyles from './wiki/WikiChrome.module.css';

export interface ActiveOverflowNavSection {
  readonly id: string;
  readonly label: string;
  readonly inDesktopAccountMenu: boolean;
}

export function resolveOverflowNavSection(
  pathname: string,
  navPluginRoutes: readonly (Pick<KinloomUiPluginRoute, 'path' | 'navLabel' | 'navMatchPrefix'> & {
    readonly pluginId: string;
  })[]
): ActiveOverflowNavSection | null {
  if (pathname === '/evidence') {
    return {
      id: 'evidence',
      label: KINLOOM_VOCABULARY.nav.evidence,
      inDesktopAccountMenu: false,
    };
  }
  if (pathname === '/kinship') {
    return {
      id: 'kinship',
      label: KINLOOM_VOCABULARY.nav.kinship,
      inDesktopAccountMenu: false,
    };
  }
  if (pathname === '/changes') {
    return {
      id: 'changes',
      label: KINLOOM_VOCABULARY.nav.recentChanges,
      inDesktopAccountMenu: true,
    };
  }
  if (pathname === '/admin') {
    return {
      id: 'admin',
      label: KINLOOM_VOCABULARY.nav.siteSettings,
      inDesktopAccountMenu: true,
    };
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

function getVisibleMenuControls(container: HTMLElement | null): HTMLElement[] {
  if (!container) {
    return [];
  }
  return [...container.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), summary')].filter(
    (el) => {
      if (el.closest('details:not([open])') && el.tagName !== 'SUMMARY') {
        return false;
      }
      if (typeof window !== 'undefined') {
        const cs = window.getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') {
          return false;
        }
        const parentLi = el.closest('li');
        if (parentLi && window.getComputedStyle(parentLi).display === 'none') {
          return false;
        }
      }
      return true;
    }
  );
}

function isFocusVisibleElement(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) {
    return false;
  }
  try {
    return el.matches(':focus-visible');
  } catch {
    return false;
  }
}

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const MOBILE_TOPBAR_AUTOHIDE_MAX_WIDTH = 1023;
const TOPBAR_HIDE_MIN_SCROLL_Y = 140;
const TOPBAR_REVEAL_TOP_Y = 32;
const TOPBAR_HIDE_DELTA_PX = 18;
const TOPBAR_REVEAL_DELTA_PX = 12;
const TOPBAR_BOTTOM_BOUNCE_GUARD_PX = 24;

export interface ExplorerTopBarProps {
  readonly canvasChromeCollapsible?: boolean;
}

export const ExplorerTopBar: React.FC<ExplorerTopBarProps> = ({ canvasChromeCollapsible = false }) => {
  const { siteConfig, bundle, featuredDocumentId, capabilities, session, dataSource } = useArchiveData();
  const authActorRef = AuthSessionActorContext.useActorRef();
  const signingOut = AuthSessionActorContext.useSelector((state) => state.matches('signingOut'));
  const {
    activeYear,
    pivotTrail,
    sourceReader,
    sourceInspector,
    openSourceReader,
    searchOpen,
    openSearch,
    inviteBannerVisible,
    inlineGuideBannerVisible,
  } = useArchiveUi();
  const onboarding = useOptionalOnboarding();
  const { preference, systemTheme, isDark, setPreference, toggleQuickTheme } = useThemePreference();
  const { routes: pluginRoutes } = useKinloomPlugins();
  const location = useLocation();
  const navigate = useNavigate();
  const navPluginRoutes = selectVisiblePluginNavRoutes(pluginRoutes, session, capabilities);

  const disclosureMenuId = useId();
  const guideMenuId = useId();
  const moreMenuId = useId();
  const [accountOpen, setAccountOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [chapterPickerOpen, setChapterPickerOpen] = useState(false);
  const [signInOpen, setSignInOpen] = useState(false);
  const [shareModalMode, setShareModalMode] = useState<'archive' | 'page' | null>(null);
  const canvasRouteKey = `${location.pathname}:${String(canvasChromeCollapsible)}`;
  const canvasRouteKeyRef = useRef(canvasRouteKey);
  useEffect(() => {
    canvasRouteKeyRef.current = canvasRouteKey;
  }, [canvasRouteKey]);
  const [topbarHiddenState, setTopbarHiddenState] = useState<{ hidden: boolean; routeKey: string }>({
    hidden: false,
    routeKey: canvasRouteKey,
  });
  const topbarHidden = topbarHiddenState.routeKey === canvasRouteKey ? topbarHiddenState.hidden : false;
  const setTopbarHidden = useCallback((hidden: boolean) => {
    const routeKey = canvasRouteKeyRef.current;
    setTopbarHiddenState((prev) =>
      prev.hidden === hidden && prev.routeKey === routeKey ? prev : { hidden, routeKey }
    );
  }, []);
  const completedChapterIds = useMemo(
    () => new Set(onboarding?.state.completed_chapter_ids ?? []),
    [onboarding?.state.completed_chapter_ids]
  );
  const [headerFocused, setHeaderFocused] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= MOBILE_TOPBAR_AUTOHIDE_MAX_WIDTH : false
  );
  const headerRef = useRef<HTMLElement | null>(null);
  const lastInteractionWasKeyboardRef = useRef(false);
  const scrollTrackerRef = useRef<{
    lastScrollY: number;
    directionAnchorY: number;
    lastDirection: 1 | -1 | 0;
  }>({
    lastScrollY: 0,
    directionAnchorY: 0,
    lastDirection: 0,
  });
  const wasOverlayOpenRef = useRef(false);
  const navLinksRef = useRef<HTMLElement | null>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);
  const accountTriggerRef = useRef<HTMLButtonElement | null>(null);
  const accountDropdownRef = useRef<HTMLElement | null>(null);
  const guideMenuRef = useRef<HTMLDivElement | null>(null);
  const guideTriggerRef = useRef<HTMLButtonElement | null>(null);
  const guideDropdownRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const moreTriggerRef = useRef<HTMLButtonElement | null>(null);
  const moreDropdownRef = useRef<HTMLDivElement | null>(null);

  useIsomorphicLayoutEffect(() => {
    const headerEl = headerRef.current;
    if (!headerEl || typeof window === 'undefined') {
      return undefined;
    }
    let cancelled = false;
    const syncTopbarHeight = (): void => {
      if (cancelled) {
        return;
      }
      const measured = Math.floor(headerEl.getBoundingClientRect().height);
      if (measured > 0) {
        document.documentElement.style.setProperty('--topbar-height', `${measured}px`);
      }
    };
    syncTopbarHeight();
    void document.fonts?.ready?.then(syncTopbarHeight);
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', syncTopbarHeight);
      return (): void => {
        cancelled = true;
        window.removeEventListener('resize', syncTopbarHeight);
      };
    }
    const observer = new ResizeObserver(syncTopbarHeight);
    observer.observe(headerEl);
    return (): void => {
      cancelled = true;
      observer.disconnect();
    };
  }, []);

  const isOverlayOrMenuOpen =
    accountOpen ||
    guideOpen ||
    moreOpen ||
    chapterPickerOpen ||
    signInOpen ||
    shareModalMode !== null ||
    searchOpen ||
    sourceReader !== null ||
    sourceInspector !== null ||
    Boolean(onboarding?.tutorialModalOpen) ||
    Boolean(onboarding?.shortcutsDialogOpen);
  const effectiveHidden = topbarHidden && !isOverlayOrMenuOpen && !headerFocused;

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    const initialY = Math.max(0, window.scrollY);
    scrollTrackerRef.current = {
      lastScrollY: initialY,
      directionAnchorY: initialY,
      lastDirection: 0,
    };
    let hadOpenDialog = false;
    let pendingFrame = false;
    let rafId: number | null = null;

    const markPointerInteraction = (): void => {
      lastInteractionWasKeyboardRef.current = false;
    };
    const markKeyboardInteraction = (event: KeyboardEvent): void => {
      if (
        event.key === 'Tab' ||
        event.key === 'ArrowDown' ||
        event.key === 'ArrowUp' ||
        event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight' ||
        event.key === 'Enter' ||
        event.key === ' '
      ) {
        lastInteractionWasKeyboardRef.current = true;
      }
    };

    const evaluateScroll = (): void => {
      pendingFrame = false;
      rafId = null;

      const scrollY = Math.max(0, window.scrollY);
      const mobileNow = window.innerWidth <= MOBILE_TOPBAR_AUTOHIDE_MAX_WIDTH;
      setIsMobileViewport(mobileNow);
      const tracker = scrollTrackerRef.current;

      if (!mobileNow) {
        setTopbarHidden(false);
        tracker.lastScrollY = scrollY;
        tracker.directionAnchorY = scrollY;
        tracker.lastDirection = 0;
        return;
      }

      const hasOpenDialog = Boolean(
        document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') ||
          document.body.style.position === 'fixed'
      );
      if (hasOpenDialog) {
        hadOpenDialog = true;
        tracker.lastScrollY = scrollY;
        tracker.directionAnchorY = scrollY;
        tracker.lastDirection = 0;
        return;
      }
      if (hadOpenDialog) {
        hadOpenDialog = false;
        tracker.lastScrollY = scrollY;
        tracker.directionAnchorY = scrollY;
        tracker.lastDirection = 0;
        if (!lastInteractionWasKeyboardRef.current) {
          setHeaderFocused(false);
        }
        return;
      }

      const jumpSentinel = document.querySelector<HTMLElement>(
        '[data-jump-strip-sentinel="true"], [data-sticky-subbar-sentinel="true"]'
      );
      const jumpSentinelTop = jumpSentinel ? jumpSentinel.getBoundingClientRect().top : null;
      const beforeJumpNaturalTop = jumpSentinelTop !== null && jumpSentinelTop > 0;

      if (scrollY <= TOPBAR_REVEAL_TOP_Y || beforeJumpNaturalTop) {
        setTopbarHidden(false);
        tracker.lastScrollY = scrollY;
        tracker.directionAnchorY = scrollY;
        tracker.lastDirection = 0;
        return;
      }

      const maxScrollY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      if (maxScrollY > TOPBAR_HIDE_MIN_SCROLL_Y && scrollY >= maxScrollY - TOPBAR_BOTTOM_BOUNCE_GUARD_PX) {
        tracker.lastScrollY = scrollY;
        return;
      }

      const stepDelta = scrollY - tracker.lastScrollY;
      if (stepDelta === 0) {
        return;
      }

      const direction: 1 | -1 = stepDelta > 0 ? 1 : -1;
      if (direction !== tracker.lastDirection) {
        tracker.lastDirection = direction;
        tracker.directionAnchorY = tracker.lastScrollY;
      }

      const cumulativeDelta = scrollY - tracker.directionAnchorY;
      const canHideAtPosition =
        jumpSentinelTop !== null ? jumpSentinelTop <= 0 : scrollY > TOPBAR_HIDE_MIN_SCROLL_Y;
      if (direction === 1 && canHideAtPosition && cumulativeDelta >= TOPBAR_HIDE_DELTA_PX) {
        if (!lastInteractionWasKeyboardRef.current) {
          setHeaderFocused(false);
        }
        setTopbarHidden(true);
        tracker.directionAnchorY = scrollY;
      } else if (direction === -1 && cumulativeDelta <= -TOPBAR_REVEAL_DELTA_PX) {
        setTopbarHidden(false);
        tracker.directionAnchorY = scrollY;
      }

      tracker.lastScrollY = scrollY;
    };

    const scheduleEvaluate = (): void => {
      if (pendingFrame) {
        return;
      }
      pendingFrame = true;
      const id = window.requestAnimationFrame(evaluateScroll);
      if (pendingFrame) {
        rafId = id;
      }
    };

    evaluateScroll();
    document.addEventListener('pointerdown', markPointerInteraction, { capture: true, passive: true });
    document.addEventListener('touchstart', markPointerInteraction, { capture: true, passive: true });
    document.addEventListener('keydown', markKeyboardInteraction, { capture: true });
    window.addEventListener('scroll', scheduleEvaluate, { passive: true });
    window.addEventListener('resize', scheduleEvaluate, { passive: true });
    return (): void => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      document.removeEventListener('pointerdown', markPointerInteraction, { capture: true });
      document.removeEventListener('touchstart', markPointerInteraction, { capture: true });
      document.removeEventListener('keydown', markKeyboardInteraction, { capture: true });
      window.removeEventListener('scroll', scheduleEvaluate);
      window.removeEventListener('resize', scheduleEvaluate);
    };
  }, [setTopbarHidden]);

  useIsomorphicLayoutEffect(() => {
    if (typeof document === 'undefined') {
      return undefined;
    }
    const root = document.documentElement;
    if (effectiveHidden) {
      root.dataset['topbarHidden'] = 'true';
      root.style.setProperty('--topbar-visible-offset', '0px');
    } else {
      root.dataset['topbarHidden'] = 'false';
      root.style.setProperty('--topbar-visible-offset', 'var(--topbar-height)');
    }
    return (): void => {
      root.dataset['topbarHidden'] = 'false';
      root.style.setProperty('--topbar-visible-offset', 'var(--topbar-height)');
    };
  }, [effectiveHidden]);

  useEffect(() => {
    if (!canvasChromeCollapsible || typeof window === 'undefined') {
      return undefined;
    }
    const handleCanvasInteract = (): void => {
      if (window.innerWidth > MOBILE_TOPBAR_AUTOHIDE_MAX_WIDTH || isOverlayOrMenuOpen) {
        return;
      }
      if (!lastInteractionWasKeyboardRef.current) {
        setHeaderFocused(false);
      }
      setTopbarHidden(true);
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && effectiveHidden && !isOverlayOrMenuOpen) {
        setTopbarHidden(false);
      }
    };
    window.addEventListener('kinloom:canvas-interact', handleCanvasInteract);
    window.addEventListener('keydown', handleKeyDown);
    return (): void => {
      window.removeEventListener('kinloom:canvas-interact', handleCanvasInteract);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [canvasChromeCollapsible, effectiveHidden, isOverlayOrMenuOpen, setTopbarHidden]);

  useEffect(() => {
    const headerEl = headerRef.current;
    if (!headerEl) {
      return undefined;
    }
    const handleFocusIn = (event: FocusEvent): void => {
      setHeaderFocused(lastInteractionWasKeyboardRef.current && isFocusVisibleElement(event.target));
    };
    const handleFocusOut = (event: FocusEvent): void => {
      const next = event.relatedTarget as Node | null;
      if (!headerEl.contains(next)) {
        setHeaderFocused(false);
      } else {
        setHeaderFocused(lastInteractionWasKeyboardRef.current && isFocusVisibleElement(next));
      }
    };
    headerEl.addEventListener('focusin', handleFocusIn);
    headerEl.addEventListener('focusout', handleFocusOut);
    return (): void => {
      headerEl.removeEventListener('focusin', handleFocusIn);
      headerEl.removeEventListener('focusout', handleFocusOut);
    };
  }, []);

  useEffect(() => {
    const wasOpen = wasOverlayOpenRef.current;
    wasOverlayOpenRef.current = isOverlayOrMenuOpen;
    if (!isOverlayOrMenuOpen) {
      if (wasOpen && typeof window !== 'undefined') {
        const currentY = Math.max(0, window.scrollY);
        scrollTrackerRef.current = {
          lastScrollY: currentY,
          directionAnchorY: currentY,
          lastDirection: 0,
        };
      }
      if (headerRef.current) {
        const active = document.activeElement;
        if (
          !lastInteractionWasKeyboardRef.current ||
          !headerRef.current.contains(active) ||
          !isFocusVisibleElement(active)
        ) {
          if (
            wasOpen &&
            !lastInteractionWasKeyboardRef.current &&
            active instanceof HTMLElement &&
            headerRef.current.contains(active)
          ) {
            active.blur();
          }
          setHeaderFocused(false);
        }
      }
    }
  }, [isOverlayOrMenuOpen]);

  const isPeopleActive = location.pathname === '/' || location.pathname.startsWith('/person/');
  const isPlacesActive = location.pathname === '/places' || location.pathname.startsWith('/place/');
  const isTimeActive = location.pathname === '/time';
  const activeOverflowSection = resolveOverflowNavSection(location.pathname, navPluginRoutes);

  const isSignedInMember = Boolean(session?.authenticated && session.principal_kind === 'user');
  const isInviteViewer = Boolean(session && session.principal_kind === 'invite_viewer');
  const showInviteSignIn = isInviteViewer && !inviteBannerVisible;
  const canShowTopBarShare = isSignedInMember || bundle?.meta.build_mode !== 'private';
  const isShareableSubpage = location.pathname !== '/' && !location.pathname.startsWith('/admin');
  const topBarShareLabel = isShareableSubpage ? 'Share this page' : 'Invite family';
  const handleTopBarShare = () => {
    setAccountOpen(false);
    setMoreOpen(false);
    setGuideOpen(false);
    setShareModalMode(isShareableSubpage ? 'page' : 'archive');
  };
  const memberLabel = session?.displayName || session?.email || 'Member';
  const hasDesktopOverflowNav = navPluginRoutes.length > 0;
  const isMoreNavActive =
    hasDesktopOverflowNav &&
    (location.pathname === '/kinship' ||
      navPluginRoutes.some((route) => isPluginNavRouteActive(route, location.pathname)));

  const navOverflowKey = `primary:${navPluginRoutes.map((route) => route.path).join('|')}`;
  useHorizontalScrollFade(navLinksRef, navOverflowKey);

  // biome-ignore lint/correctness/useExhaustiveDependencies: close menus and center active mobile nav item on route change
  useEffect(() => {
    setAccountOpen(false);
    setGuideOpen(false);
    setMoreOpen(false);
    setChapterPickerOpen(false);
    setTopbarHidden(false);
    const activeLink = navLinksRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (activeLink && typeof activeLink.scrollIntoView === 'function') {
      activeLink.scrollIntoView({
        behavior: scrollBehaviorForMotion(),
        block: 'nearest',
        inline: 'center',
      });
    }
  }, [location.pathname, navOverflowKey]);

  useEffect(() => {
    if (!moreOpen) {
      return undefined;
    }
    const initialItems = getVisibleMenuControls(moreDropdownRef.current);
    initialItems[0]?.focus();
    const onPointerDown = (event: PointerEvent): void => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(event.target as Node)) {
        setMoreOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMoreOpen(false);
        moreTriggerRef.current?.focus();
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const items = getVisibleMenuControls(moreDropdownRef.current);
        if (items.length > 0) {
          event.preventDefault();
          const activeIdx = items.indexOf(document.activeElement as HTMLElement);
          const delta = event.key === 'ArrowDown' ? 1 : -1;
          const nextIdx = activeIdx === -1 ? 0 : (activeIdx + delta + items.length) % items.length;
          items[nextIdx]?.focus();
        }
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return (): void => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [moreOpen]);

  useEffect(() => {
    if (!guideOpen) {
      return undefined;
    }
    const items = [
      ...(guideDropdownRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? []),
    ];
    items[0]?.focus();
    const onPointerDown = (event: PointerEvent): void => {
      if (guideMenuRef.current && !guideMenuRef.current.contains(event.target as Node)) {
        setGuideOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setGuideOpen(false);
        guideTriggerRef.current?.focus();
        return;
      }
      if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && items.length > 0) {
        event.preventDefault();
        const activeIdx = items.indexOf(document.activeElement as HTMLElement);
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        const nextIdx = activeIdx === -1 ? 0 : (activeIdx + delta + items.length) % items.length;
        items[nextIdx]?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return (): void => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [guideOpen]);

  useEffect(() => {
    if (!accountOpen) {
      return undefined;
    }
    const initialItems = getVisibleMenuControls(accountDropdownRef.current);
    initialItems[0]?.focus({ preventScroll: true });
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Element && target.closest('[data-testid="mobile-menu-scrim"]')) {
        return;
      }
      const inTriggerWrap = Boolean(accountMenuRef.current?.contains(target as Node));
      const inDropdown = Boolean(accountDropdownRef.current?.contains(target as Node));
      if (!inTriggerWrap && !inDropdown) {
        setAccountOpen(false);
        accountTriggerRef.current?.blur();
        setHeaderFocused(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setAccountOpen(false);
        accountTriggerRef.current?.focus({ preventScroll: true });
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const items = getVisibleMenuControls(accountDropdownRef.current);
        if (items.length > 0) {
          event.preventDefault();
          const activeIdx = items.indexOf(document.activeElement as HTMLElement);
          const delta = event.key === 'ArrowDown' ? 1 : -1;
          const nextIdx = activeIdx === -1 ? 0 : (activeIdx + delta + items.length) % items.length;
          items[nextIdx]?.focus();
        }
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return (): void => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [accountOpen]);

  const handleOpenSources = (): void => {
    setAccountOpen(false);
    setGuideOpen(false);
    setMoreOpen(false);
    openSourceReader({ sourceId: featuredDocumentId ?? '' });
  };

  const handleOpenChecklist = (): void => {
    setAccountOpen(false);
    setGuideOpen(false);
    if (!onboarding) {
      return;
    }
    onboarding.reopenChecklist();
    const targetPath = onboarding.role === 'admin' ? '/admin' : '/';
    if (location.pathname !== targetPath) {
      navigate(targetPath);
    }
    window.setTimeout(() => {
      const el = document.getElementById('onboarding-checklist');
      el?.focus({ preventScroll: false });
    }, 0);
  };

  const handleOpenGuideDialog = (chapterId?: string): void => {
    setAccountOpen(false);
    setGuideOpen(false);
    setChapterPickerOpen(false);
    onboarding?.openGuide(chapterId);
  };

  const handleOpenShortcuts = (): void => {
    setAccountOpen(false);
    setGuideOpen(false);
    onboarding?.openShortcutsDialog();
  };

  const handleResetOnboarding = (): void => {
    setAccountOpen(false);
    setGuideOpen(false);
    onboarding?.resetProgress();
  };

  const handleLogout = (): void => {
    if (!dataSource.logout) {
      return;
    }
    setAccountOpen(false);
    authActorRef.send({ type: 'SIGN_OUT' });
  };

  const accountMenuNode = accountOpen ? (
    <nav
      id={disclosureMenuId}
      ref={accountDropdownRef}
      className={joinClasses(
        cx(wikiChromeStyles, 'topbar-account-menu'),
        cx(topBarStyles, 'topbar-disclosure-panel')
      )}
      aria-label={isSignedInMember ? 'Account options' : 'Archive menu'}
    >
      {isSignedInMember && (
        <div className={cx(wikiChromeStyles, 'topbar-account-menu-header')}>
          <strong>{memberLabel}</strong>
          <span className={cx(wikiChromeStyles, 'wiki-role-chip')}>
            {session?.role === 'admin' ? 'Admin' : 'Editor'}
          </span>
        </div>
      )}

      {isInviteViewer && (
        <div className={cx(wikiChromeStyles, 'topbar-account-menu-header')}>
          <strong>{session?.inviteLabel ? `Invite: ${session.inviteLabel}` : 'Family Invite'}</strong>
          <span className={cx(wikiChromeStyles, 'wiki-role-chip')}>Viewer</span>
        </div>
      )}

      <ul className={cx(topBarStyles, 'topbar-disclosure-list')}>
        {isSignedInMember && (
          <li>
            <button
              type="button"
              className={cx(wikiChromeStyles, 'topbar-account-item')}
              data-testid="account-menu-invite-family"
              onClick={() => {
                setAccountOpen(false);
                setShareModalMode('archive');
              }}
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M8 2v8.5" />
                <path d="M4.75 5.25L8 2l3.25 3.25" />
                <path d="M3 9.5v3.25A1.25 1.25 0 0 0 4.25 14h7.5A1.25 1.25 0 0 0 13 12.75V9.5" />
              </svg>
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
                setAccountOpen(false);
                setShareModalMode('page');
              }}
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M8 2v8.5" />
                <path d="M4.75 5.25L8 2l3.25 3.25" />
                <path d="M3 9.5v3.25A1.25 1.25 0 0 0 4.25 14h7.5A1.25 1.25 0 0 0 13 12.75V9.5" />
              </svg>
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
              onClick={handleTopBarShare}
            >
              {isShareableSubpage ? 'Share This Page' : 'Share Archive'}
            </button>
          </li>
        )}
        {showInviteSignIn && (
          <li>
            <button
              type="button"
              className={cx(wikiChromeStyles, 'topbar-account-item')}
              onClick={() => {
                setAccountOpen(false);
                setSignInOpen(true);
              }}
            >
              Sign in to edit
            </button>
          </li>
        )}

        <li className={cx(topBarStyles, 'topbar-account-item-mobile-only')}>
          <button
            type="button"
            className={cx(wikiChromeStyles, 'topbar-account-item')}
            onClick={handleOpenSources}
          >
            {KINLOOM_VOCABULARY.nav.sources}
          </button>
        </li>

        <li className={cx(topBarStyles, 'topbar-account-item-mobile-only')}>
          <Link
            to="/evidence"
            className={joinClasses(
              cx(wikiChromeStyles, 'topbar-account-item'),
              location.pathname === '/evidence' ? 'active' : ''
            )}
            aria-current={location.pathname === '/evidence' ? 'page' : undefined}
            onClick={() => {
              setAccountOpen(false);
            }}
          >
            {KINLOOM_VOCABULARY.nav.evidenceFull}
          </Link>
        </li>

        <li className={cx(topBarStyles, 'topbar-account-item-mobile-only')}>
          <Link
            to="/kinship"
            className={joinClasses(
              cx(wikiChromeStyles, 'topbar-account-item'),
              location.pathname === '/kinship' ? 'active' : ''
            )}
            aria-current={location.pathname === '/kinship' ? 'page' : undefined}
            onClick={() => {
              setAccountOpen(false);
            }}
          >
            {KINLOOM_VOCABULARY.nav.kinshipFull}
          </Link>
        </li>

        {navPluginRoutes.map((route) => {
          const isActive = isPluginNavRouteActive(route, location.pathname);
          return (
            <li
              key={`mobile:${route.pluginId}:${route.path}`}
              className={cx(topBarStyles, 'topbar-account-item-mobile-only')}
            >
              <Link
                to={route.path}
                className={joinClasses(cx(wikiChromeStyles, 'topbar-account-item'), isActive ? 'active' : '')}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => {
                  setAccountOpen(false);
                }}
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

        {onboarding && (
          <li className={cx(topBarStyles, 'topbar-account-item-mobile-only topbar-mobile-guide-li')}>
            <hr className={cx(wikiChromeStyles, 'topbar-account-divider')} style={{ border: 0 }} />
            <div
              className={cx(wikiChromeStyles, 'topbar-menu-group')}
              role="group"
              aria-label="Guide and help"
            >
              <div className={cx(wikiChromeStyles, 'topbar-theme-group-label')} aria-hidden="true">
                Guide &amp; Tutorials
              </div>
              <button
                type="button"
                className={cx(wikiChromeStyles, 'topbar-account-item')}
                onClick={() => {
                  handleOpenGuideDialog();
                }}
              >
                Interactive Tutorials
              </button>
              <button
                type="button"
                className={cx(wikiChromeStyles, 'topbar-account-item')}
                onClick={handleOpenChecklist}
              >
                Getting Started Checklist
              </button>
              <button
                type="button"
                className={joinClasses(
                  cx(wikiChromeStyles, 'topbar-account-item'),
                  cx(topBarStyles, 'topbar-shortcuts-item')
                )}
                onClick={handleOpenShortcuts}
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
                  onClick={handleResetOnboarding}
                >
                  Reset Tutorial &amp; Onboarding Progress
                </button>
              </details>
            </div>
          </li>
        )}

        {isSignedInMember && capabilities.hasRevisionHistory && (
          <li>
            <Link
              to="/changes"
              className={cx(
                wikiChromeStyles,
                `topbar-account-item ${location.pathname === '/changes' ? 'active' : ''}`
              )}
              aria-current={location.pathname === '/changes' ? 'page' : undefined}
              onClick={() => {
                setAccountOpen(false);
              }}
            >
              {KINLOOM_VOCABULARY.nav.recentChanges}
            </Link>
          </li>
        )}

        {isSignedInMember && capabilities.canManageSite && (
          <li>
            <Link
              to="/admin"
              className={cx(
                wikiChromeStyles,
                `topbar-account-item ${location.pathname === '/admin' ? 'active' : ''}`
              )}
              aria-current={location.pathname === '/admin' ? 'page' : undefined}
              onClick={() => {
                setAccountOpen(false);
              }}
            >
              {KINLOOM_VOCABULARY.nav.siteSettings}
            </Link>
          </li>
        )}

        <li>
          <hr className={cx(wikiChromeStyles, 'topbar-account-divider')} style={{ border: 0 }} />
          <div
            className={cx(wikiChromeStyles, 'topbar-theme-group')}
            role="radiogroup"
            aria-label="Appearance"
          >
            <div className={cx(wikiChromeStyles, 'topbar-theme-group-label')} aria-hidden="true">
              Appearance
            </div>
            {(
              [
                { value: 'light', label: 'Light', hint: null, ariaLabel: 'Light theme' },
                { value: 'dark', label: 'Dark', hint: null, ariaLabel: 'Dark theme' },
                {
                  value: 'system',
                  label: 'System',
                  hint: ` (${systemTheme})`,
                  ariaLabel: `System theme (currently ${systemTheme})`,
                },
              ] as const
            ).map((option) => (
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

        {isSignedInMember && dataSource.logout && (
          <li className={cx(topBarStyles, 'topbar-disclosure-danger-item')}>
            <button
              type="button"
              className={cx(wikiChromeStyles, 'topbar-account-item is-danger')}
              disabled={signingOut}
              onClick={() => {
                handleLogout();
              }}
            >
              {signingOut ? 'Signing out…' : 'Sign Out'}
            </button>
          </li>
        )}
      </ul>
    </nav>
  ) : null;

  return (
    <>
      {/* biome-ignore lint/a11y/useValidAnchor: skip-to-content landmark anchor */}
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
      <header
        ref={headerRef}
        data-hidden={effectiveHidden ? 'true' : 'false'}
        className={cx(topBarStyles, 'topbar')}
      >
        <div className={cx(topBarStyles, 'topbar-left')}>
          <Link to="/" className={cx(topBarStyles, 'brand-link')} title={siteConfig.site.title}>
            {siteConfig.site.title}
          </Link>

          <nav ref={navLinksRef} className={cx(topBarStyles, 'nav-links')} aria-label="Primary">
            <Link
              to="/"
              data-label={KINLOOM_VOCABULARY.nav.people}
              className={cx(topBarStyles, `nav-pill ${isPeopleActive ? 'active' : ''}`)}
              aria-current={isPeopleActive ? 'page' : undefined}
            >
              {KINLOOM_VOCABULARY.nav.people}
            </Link>
            <Link
              to="/places"
              data-label={KINLOOM_VOCABULARY.nav.places}
              className={cx(topBarStyles, `nav-pill ${isPlacesActive ? 'active' : ''}`)}
              aria-current={isPlacesActive ? 'page' : undefined}
            >
              {KINLOOM_VOCABULARY.nav.places}
            </Link>
            <Link
              to="/evidence"
              data-label={KINLOOM_VOCABULARY.nav.evidence}
              className={cx(
                topBarStyles,
                `nav-pill nav-pill-desktop-only ${location.pathname === '/evidence' ? 'active' : ''}`
              )}
              aria-current={location.pathname === '/evidence' ? 'page' : undefined}
            >
              {KINLOOM_VOCABULARY.nav.evidence}
            </Link>

            <span className={cx(topBarStyles, 'nav-divider nav-pill-desktop-only')} aria-hidden="true" />

            <Link
              to="/time"
              data-label={KINLOOM_VOCABULARY.nav.time}
              className={cx(topBarStyles, `nav-pill ${isTimeActive ? 'active' : ''}`)}
              aria-current={isTimeActive ? 'page' : undefined}
            >
              {KINLOOM_VOCABULARY.nav.time}
            </Link>
            <Link
              to="/tree"
              data-label={KINLOOM_VOCABULARY.nav.tree}
              className={cx(topBarStyles, `nav-pill ${location.pathname === '/tree' ? 'active' : ''}`)}
              aria-current={location.pathname === '/tree' ? 'page' : undefined}
            >
              {KINLOOM_VOCABULARY.nav.tree}
            </Link>
            <Link
              to="/map"
              data-label={KINLOOM_VOCABULARY.nav.map}
              className={cx(topBarStyles, `nav-pill ${location.pathname === '/map' ? 'active' : ''}`)}
              aria-current={location.pathname === '/map' ? 'page' : undefined}
            >
              {KINLOOM_VOCABULARY.nav.map}
            </Link>
            {hasDesktopOverflowNav ? (
              <div className={cx(topBarStyles, 'topbar-more-wrap nav-pill-desktop-only')} ref={moreMenuRef}>
                <button
                  ref={moreTriggerRef}
                  type="button"
                  className={cx(
                    topBarStyles,
                    `nav-pill nav-more-btn ${isMoreNavActive || moreOpen ? 'active' : ''}`
                  )}
                  aria-expanded={moreOpen}
                  aria-controls={moreMenuId}
                  aria-label="More archive sections"
                  onClick={() => {
                    setAccountOpen(false);
                    setGuideOpen(false);
                    setMoreOpen((open) => !open);
                  }}
                >
                  <span>More</span>
                  <svg
                    className={cx(topBarStyles, 'topbar-more-caret')}
                    width="10"
                    height="10"
                    viewBox="0 0 12 12"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M3 4.5L6 7.5L9 4.5" />
                  </svg>
                </button>
                {moreOpen && (
                  <div
                    id={moreMenuId}
                    ref={moreDropdownRef}
                    className={joinClasses(
                      cx(wikiChromeStyles, 'topbar-account-menu'),
                      cx(topBarStyles, 'topbar-disclosure-panel topbar-more-menu')
                    )}
                    role="region"
                    aria-label="More archive sections"
                  >
                    <ul className={cx(topBarStyles, 'topbar-disclosure-list')}>
                      <li>
                        <Link
                          to="/kinship"
                          className={joinClasses(
                            cx(wikiChromeStyles, 'topbar-account-item'),
                            location.pathname === '/kinship' ? 'active' : ''
                          )}
                          aria-current={location.pathname === '/kinship' ? 'page' : undefined}
                          onClick={() => {
                            setMoreOpen(false);
                          }}
                        >
                          {KINLOOM_VOCABULARY.nav.kinship}
                        </Link>
                      </li>
                      {navPluginRoutes.map((route) => {
                        const isActive = isPluginNavRouteActive(route, location.pathname);
                        return (
                          <li key={`more:${route.pluginId}:${route.path}`}>
                            <Link
                              to={route.path}
                              className={joinClasses(
                                cx(wikiChromeStyles, 'topbar-account-item'),
                                isActive ? 'active' : ''
                              )}
                              aria-current={isActive ? 'page' : undefined}
                              onClick={() => {
                                setMoreOpen(false);
                              }}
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
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              <Link
                to="/kinship"
                data-label={KINLOOM_VOCABULARY.nav.kinship}
                className={cx(
                  topBarStyles,
                  `nav-pill nav-pill-desktop-only ${location.pathname === '/kinship' ? 'active' : ''}`
                )}
                aria-current={location.pathname === '/kinship' ? 'page' : undefined}
              >
                {KINLOOM_VOCABULARY.nav.kinship}
              </Link>
            )}
            <PluginSlot name="topBarNav" className={cx(topBarStyles, 'topbar-nav-plugin-slot')} />
          </nav>
        </div>

        <div className={cx(topBarStyles, 'topbar-center')}>
          {activeYear !== null && location.pathname.startsWith('/person/') && (
            <Link
              to={`/time?year=${activeYear}`}
              className={cx(topBarStyles, 'year-readout')}
              aria-live="polite"
              title={`Active timeline year ${activeYear} — see where everyone was in ${activeYear}`}
            >
              {activeYear}
            </Link>
          )}

          <button
            type="button"
            className={cx(topBarStyles, 'topbar-utility-btn nav-pill-desktop-only')}
            onClick={handleOpenSources}
          >
            {KINLOOM_VOCABULARY.nav.sources}
          </button>

          <button
            type="button"
            className={cx(topBarStyles, 'topbar-utility-btn nav-search-btn nav-pill-desktop-only')}
            onClick={openSearch}
            aria-label={KINLOOM_VOCABULARY.nav.searchDesktop}
            aria-keyshortcuts="/ Meta+K Control+K"
            title={KINLOOM_VOCABULARY.nav.searchTooltip}
          >
            <span>Search</span>{' '}
            <kbd translate="no" className="kl-kbd">
              /
            </kbd>
          </button>

          {canShowTopBarShare && (
            <button
              type="button"
              className={cx(topBarStyles, 'topbar-theme-btn nav-pill-desktop-only')}
              data-testid="topbar-share-desktop-btn"
              onClick={handleTopBarShare}
              aria-label={topBarShareLabel}
              title={topBarShareLabel}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M8 2v8.5" />
                <path d="M4.75 5.25L8 2l3.25 3.25" />
                <path d="M3 9.5v3.25A1.25 1.25 0 0 0 4.25 14h7.5A1.25 1.25 0 0 0 13 12.75V9.5" />
              </svg>
            </button>
          )}

          <button
            type="button"
            className={cx(topBarStyles, 'topbar-theme-btn')}
            onClick={toggleQuickTheme}
            aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
            title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            {isDark ? (
              <svg
                width="17"
                height="17"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="10" cy="10" r="3.5" />
                <path d="M10 2.5V4.2M10 15.8V17.5M2.5 10H4.2M15.8 10H17.5M4.7 4.7L5.9 5.9M14.1 14.1L15.3 15.3M15.3 4.7L14.1 5.9M5.9 14.1L4.7 15.3" />
              </svg>
            ) : (
              <svg
                width="17"
                height="17"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M16.2 12.6A6.5 6.5 0 0 1 7.4 3.8a6.5 6.5 0 1 0 8.8 8.8Z" />
              </svg>
            )}
          </button>

          {showInviteSignIn && (
            <button
              type="button"
              className={cx(topBarStyles, 'topbar-utility-btn nav-pill-desktop-only')}
              onClick={() => {
                setSignInOpen(true);
              }}
            >
              {KINLOOM_VOCABULARY.nav.signInToEdit}
            </button>
          )}

          {isSignedInMember && (
            <button
              type="button"
              className={cx(topBarStyles, 'topbar-mobile-icon-btn')}
              data-testid="topbar-share-btn"
              onClick={handleTopBarShare}
              aria-label={topBarShareLabel}
              title={topBarShareLabel}
            >
              <svg
                width="17"
                height="17"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M8 2v8.5" />
                <path d="M4.75 5.25L8 2l3.25 3.25" />
                <path d="M3 9.5v3.25A1.25 1.25 0 0 0 4.25 14h7.5A1.25 1.25 0 0 0 13 12.75V9.5" />
              </svg>
            </button>
          )}

          <button
            type="button"
            className={cx(topBarStyles, 'topbar-mobile-icon-btn')}
            onClick={openSearch}
            aria-label={KINLOOM_VOCABULARY.nav.searchAria}
            title={KINLOOM_VOCABULARY.nav.searchAria}
          >
            <svg
              width="17"
              height="17"
              viewBox="0 0 18 18"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="8" cy="8" r="5.5" />
              <path d="M12.2 12.2L16 16" />
            </svg>
          </button>

          <div
            className={joinClasses(
              cx(wikiChromeStyles, 'topbar-account'),
              cx(topBarStyles, isSignedInMember ? '' : 'topbar-account-mobile-only')
            )}
            ref={accountMenuRef}
          >
            {isSignedInMember ? (
              <button
                ref={accountTriggerRef}
                type="button"
                className={joinClasses(
                  cx(wikiChromeStyles, `topbar-account-btn ${accountOpen ? 'is-open' : ''}`),
                  activeOverflowSection ? cx(topBarStyles, 'topbar-menu-active-mobile') : '',
                  activeOverflowSection?.inDesktopAccountMenu
                    ? cx(topBarStyles, 'topbar-menu-active-desktop')
                    : ''
                )}
                aria-expanded={accountOpen}
                aria-controls={disclosureMenuId}
                aria-label={`Account menu for ${memberLabel}`}
                aria-description={
                  activeOverflowSection ? `Current section: ${activeOverflowSection.label}` : undefined
                }
                data-active-section={activeOverflowSection?.label}
                title={
                  activeOverflowSection
                    ? `Account menu (${activeOverflowSection.label})`
                    : `Account menu for ${memberLabel}`
                }
                onClick={(event) => {
                  setMoreOpen(false);
                  setGuideOpen(false);
                  const closing = accountOpen;
                  setAccountOpen(!closing);
                  if (closing && event.detail > 0) {
                    accountTriggerRef.current?.blur();
                    setHeaderFocused(false);
                  }
                }}
              >
                <span className={cx(wikiChromeStyles, 'topbar-account-avatar')} aria-hidden="true">
                  {initialsOf(memberLabel)}
                </span>
                <span className={cx(wikiChromeStyles, 'topbar-account-name')}>{memberLabel}</span>
                <svg
                  className={cx(wikiChromeStyles, 'topbar-account-caret')}
                  width="10"
                  height="10"
                  viewBox="0 0 12 12"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M3 4.5L6 7.5L9 4.5" />
                </svg>
              </button>
            ) : (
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
                aria-description={
                  activeOverflowSection ? `Current section: ${activeOverflowSection.label}` : undefined
                }
                data-active-section={activeOverflowSection?.label}
                title={
                  activeOverflowSection ? `Archive menu (${activeOverflowSection.label})` : 'Archive menu'
                }
                onClick={(event) => {
                  setMoreOpen(false);
                  setGuideOpen(false);
                  const closing = accountOpen;
                  setAccountOpen(!closing);
                  if (closing && event.detail > 0) {
                    accountTriggerRef.current?.blur();
                    setHeaderFocused(false);
                  }
                }}
              >
                {accountOpen ? (
                  <svg
                    width="17"
                    height="17"
                    viewBox="0 0 18 18"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M4.5 4.5l9 9M13.5 4.5l-9 9" />
                  </svg>
                ) : (
                  <svg
                    width="17"
                    height="17"
                    viewBox="0 0 18 18"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M3 5h12M3 9h12M3 13h12" />
                  </svg>
                )}
              </button>
            )}

            {!isMobileViewport && accountMenuNode}
          </div>

          {onboarding && !inlineGuideBannerVisible && (
            <div
              className={joinClasses(
                cx(wikiChromeStyles, 'topbar-account'),
                cx(topBarStyles, 'nav-pill-desktop-only topbar-guide-desktop-only')
              )}
              ref={guideMenuRef}
            >
              <button
                ref={guideTriggerRef}
                type="button"
                className={cx(topBarStyles, `topbar-utility-btn nav-guide-btn ${guideOpen ? 'active' : ''}`)}
                aria-label="Guide"
                aria-haspopup="menu"
                aria-expanded={guideOpen}
                aria-controls={guideMenuId}
                onClick={() => {
                  setAccountOpen(false);
                  setMoreOpen(false);
                  setChapterPickerOpen(false);
                  setGuideOpen((open) => !open);
                }}
              >
                <span>Guide</span>
                {onboarding.tutorialCatalog.totalCount > 0 &&
                  onboarding.tutorialCatalog.completedCount < onboarding.tutorialCatalog.totalCount && (
                    <span
                      className={cx(topBarStyles, 'topbar-guide-badge')}
                      aria-hidden="true"
                      title={`${onboarding.tutorialCatalog.completedCount} of ${onboarding.tutorialCatalog.totalCount} chapters completed`}
                    >
                      {onboarding.tutorialCatalog.completedCount}/{onboarding.tutorialCatalog.totalCount}
                    </span>
                  )}
              </button>
              {guideOpen && (
                <div
                  id={guideMenuId}
                  ref={guideDropdownRef}
                  role="menu"
                  aria-label="Guide and help"
                  className={joinClasses(
                    cx(wikiChromeStyles, 'topbar-account-menu'),
                    cx(topBarStyles, 'topbar-disclosure-panel')
                  )}
                >
                  <button
                    type="button"
                    role="menuitem"
                    aria-label="Interactive Tutorials"
                    className={cx(wikiChromeStyles, 'topbar-account-item')}
                    onClick={() => {
                      handleOpenGuideDialog();
                    }}
                  >
                    <span>Interactive Tutorials</span>
                    {onboarding.tutorialCatalog.totalCount > 0 && (
                      <span className={cx(topBarStyles, 'topbar-guide-badge')} aria-hidden="true">
                        {onboarding.tutorialCatalog.completedCount}/{onboarding.tutorialCatalog.totalCount}
                      </span>
                    )}
                  </button>
                  {onboarding.tutorialCatalog.chapters.length > 0 && (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        aria-expanded={chapterPickerOpen}
                        className={cx(wikiChromeStyles, 'topbar-account-item')}
                        onClick={() => {
                          setChapterPickerOpen((open) => !open);
                        }}
                      >
                        <span>Jump to chapter…</span>
                        <span aria-hidden="true">{chapterPickerOpen ? '▴' : '▾'}</span>
                      </button>
                      {chapterPickerOpen && (
                        <div
                          className={cx(topBarStyles, 'topbar-guide-chapter-list')}
                          role="group"
                          aria-label="Tutorial chapters"
                        >
                          {onboarding.tutorialCatalog.chapters.map((chapter) => (
                            <button
                              key={chapter.id}
                              type="button"
                              role="menuitem"
                              className={cx(wikiChromeStyles, 'topbar-account-item')}
                              onClick={() => {
                                handleOpenGuideDialog(chapter.id);
                              }}
                            >
                              <span>{chapter.title}</span>
                              {completedChapterIds.has(chapter.id) && (
                                <>
                                  <span className={cx(topBarStyles, 'topbar-guide-badge')} aria-hidden="true">
                                    ✓
                                  </span>
                                  <span className="visually-hidden"> (completed)</span>
                                </>
                              )}
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    className={cx(wikiChromeStyles, 'topbar-account-item')}
                    onClick={handleOpenChecklist}
                  >
                    Getting Started Checklist
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className={joinClasses(
                      cx(wikiChromeStyles, 'topbar-account-item'),
                      cx(topBarStyles, 'topbar-shortcuts-item')
                    )}
                    onClick={handleOpenShortcuts}
                  >
                    Keyboard Shortcuts
                  </button>
                  <hr className={cx(wikiChromeStyles, 'topbar-account-divider')} style={{ border: 0 }} />
                  <button
                    type="button"
                    role="menuitem"
                    className={joinClasses(
                      cx(wikiChromeStyles, 'topbar-account-item'),
                      cx(topBarStyles, 'topbar-quiet-secondary-item')
                    )}
                    onClick={handleResetOnboarding}
                  >
                    Reset Tutorial &amp; Onboarding Progress
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {pivotTrail.length > 1 && location.pathname.startsWith('/person/') && (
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
        )}
      </header>
      {canvasChromeCollapsible && isMobileViewport && effectiveHidden && (
        <button
          type="button"
          className={cx(topBarStyles, 'topbar-canvas-reveal-btn')}
          data-testid="canvas-reveal-nav-btn"
          aria-label="Show navigation"
          title="Show navigation"
          onClick={() => {
            setTopbarHidden(false);
          }}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 18 18"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M3 5h12" />
            <path d="M3 9h12" />
            <path d="M5.5 12.5L9 15.5l3.5-3" />
          </svg>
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
            setAccountOpen(false);
            accountTriggerRef.current?.blur();
            setHeaderFocused(false);
          }}
        />
      )}
      {isMobileViewport && accountMenuNode}
      {isInviteViewer && (
        <SignInModal
          open={signInOpen}
          inviteLabel={session?.inviteLabel}
          onClose={() => {
            setSignInOpen(false);
          }}
        />
      )}
      {shareModalMode !== null && (
        <ShareInviteModal
          open={true}
          mode={shareModalMode}
          targetPath={shareModalMode === 'page' ? `${location.pathname}${location.search}` : '/'}
          onClose={() => {
            setShareModalMode(null);
          }}
        />
      )}
    </>
  );
};
