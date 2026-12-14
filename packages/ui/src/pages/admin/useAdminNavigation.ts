import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { scrollBehaviorForMotion } from '../../hooks/keyboardNav.js';
import { useHorizontalScrollFade } from '../../hooks/useHorizontalScrollFade.js';
import type { ChangelogCategoryFilter, ChangelogKindFilter } from '../../lib/adminChangelogsModel.js';
import type { AdminDocsKindFilter } from '../../lib/adminDocsModel.js';
import { ADMIN_TAB_LABELS } from '../../lib/vocabulary.js';
import type { AdminSectionTabId } from './AdminSettingsShell.js';

export const ADMIN_TABS: readonly { readonly id: AdminSectionTabId; readonly label: string }[] = [
  { id: 'access', label: ADMIN_TAB_LABELS.access },
  { id: 'updates', label: ADMIN_TAB_LABELS.updates },
  { id: 'plugins', label: ADMIN_TAB_LABELS.plugins },
  { id: 'system', label: ADMIN_TAB_LABELS.system },
];

const HASH_TAB_MAP: Readonly<Record<string, AdminSectionTabId>> = {
  updates: 'updates',
  'site-updates': 'updates',
  'plugin-settings': 'plugins',
  plugins: 'plugins',
  diagnostics: 'system',
  docs: 'system',
  'admin-docs': 'system',
  changelogs: 'system',
  'admin-changelogs': 'system',
  invites: 'access',
  'agent-tokens': 'access',
};

function resolveHashTab(hash: string): AdminSectionTabId | null {
  const cleanHash = hash.replace(/^#/, '').toLowerCase();
  return cleanHash ? (HASH_TAB_MAP[cleanHash] ?? null) : null;
}

function resolveAdminTabFromLocation(searchTab: string | null, hash: string): AdminSectionTabId {
  const hashTab = resolveHashTab(hash);
  if (hashTab) {
    return hashTab;
  }
  if (
    searchTab === 'access' ||
    searchTab === 'updates' ||
    searchTab === 'plugins' ||
    searchTab === 'system'
  ) {
    return searchTab;
  }
  return 'access';
}

function parseDocsKindParam(raw: string | null): AdminDocsKindFilter {
  return raw === 'core' || raw === 'plugin' ? raw : 'all';
}

function parseChangelogKindParam(raw: string | null): ChangelogKindFilter {
  return raw === 'module' || raw === 'plugin' ? raw : 'all';
}

function parseChangelogCategoryParam(raw: string | null): ChangelogCategoryFilter {
  if (raw === 'added' || raw === 'changed' || raw === 'fixed' || raw === 'security' || raw === 'breaking') {
    return raw;
  }
  return 'all';
}

function getStickyTop(navBar: HTMLElement): number {
  const computedTop =
    typeof window.getComputedStyle === 'function'
      ? Number.parseFloat(window.getComputedStyle(navBar).top)
      : 0;
  return Number.isFinite(computedTop) ? computedTop : 0;
}

function scrollTabBarToTop(sentinel: HTMLDivElement | null, navBar: HTMLDivElement | null): void {
  if (!sentinel || !navBar) {
    return;
  }
  const stickyTop = getStickyTop(navBar);
  const rootTopbarVar =
    typeof document !== 'undefined' && typeof window.getComputedStyle === 'function'
      ? Number.parseFloat(
          window.getComputedStyle(document.documentElement).getPropertyValue('--topbar-height')
        )
      : Number.NaN;
  const headerEl = typeof document !== 'undefined' ? document.querySelector<HTMLElement>('header') : null;
  const headerHeight = headerEl ? headerEl.getBoundingClientRect().height : 0;
  const fullTopbarHeight = Math.max(
    stickyTop,
    Number.isFinite(rootTopbarVar) ? rootTopbarVar : 0,
    Number.isFinite(headerHeight) ? headerHeight : 0
  );
  const sentinelTop = sentinel.getBoundingClientRect().top;
  if (sentinelTop < fullTopbarHeight) {
    const sentinelAbsTop = sentinelTop + window.scrollY;
    const targetScrollY =
      sentinelAbsTop <= fullTopbarHeight + 220
        ? 0
        : Math.max(0, Math.round(sentinelAbsTop - fullTopbarHeight));
    window.scrollTo({ top: targetScrollY, behavior: scrollBehaviorForMotion() });
  }
}

function centerActiveTabButton(navBar: HTMLDivElement | null, activeTab: AdminSectionTabId): void {
  if (typeof document === 'undefined' || !navBar) {
    return;
  }
  const activeBtn = document.getElementById(`admin-tab-${activeTab}`);
  if (!activeBtn) {
    return;
  }
  const maxScrollLeft = navBar.scrollWidth - navBar.clientWidth;
  if (maxScrollLeft <= 0) {
    return;
  }
  const navRect = navBar.getBoundingClientRect();
  const btnRect = activeBtn.getBoundingClientRect();
  const edgeBuffer = Math.min(32, navBar.clientWidth * 0.12);
  if (btnRect.left >= navRect.left + edgeBuffer && btnRect.right <= navRect.right - edgeBuffer) {
    return;
  }
  const btnCenterOffset = navBar.scrollLeft + (btnRect.left - navRect.left) + btnRect.width / 2;
  const targetLeft = Math.max(
    0,
    Math.min(maxScrollLeft, Math.round(btnCenterOffset - navBar.clientWidth / 2))
  );
  if (typeof navBar.scrollTo === 'function') {
    navBar.scrollTo({ left: targetLeft, behavior: 'auto' });
  } else {
    navBar.scrollLeft = targetLeft;
  }
}

function resolveNextKeyboardTab(key: string, currentIndex: number): (typeof ADMIN_TABS)[number] | undefined {
  if (key === 'ArrowRight') {
    return ADMIN_TABS[(currentIndex + 1) % ADMIN_TABS.length];
  }
  if (key === 'ArrowLeft') {
    return ADMIN_TABS[(currentIndex - 1 + ADMIN_TABS.length) % ADMIN_TABS.length];
  }
  if (key === 'Home') {
    return ADMIN_TABS[0];
  }
  if (key === 'End') {
    return ADMIN_TABS[ADMIN_TABS.length - 1];
  }
  return undefined;
}

export function useAdminNavigation() {
  const location = useLocation();
  const navigate = useNavigate();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);

  const activeTab = resolveAdminTabFromLocation(searchParams.get('tab'), location.hash);
  const docsSelectedId = searchParams.get('doc');
  const docsKindFilter = parseDocsKindParam(searchParams.get('docsKind'));
  const docsQuery = searchParams.get('docsQ') ?? '';
  const changelogKindFilter = parseChangelogKindParam(searchParams.get('clKind'));
  const changelogModuleFilter = searchParams.get('clMod') ?? 'all';
  const changelogCategoryFilter = parseChangelogCategoryParam(searchParams.get('clCat'));

  const updateUrlParams = useCallback(
    (
      mutator: (params: URLSearchParams) => void,
      options: { readonly replace?: boolean; readonly clearHash?: boolean } = {}
    ) => {
      const next = new URLSearchParams(location.search);
      mutator(next);
      const nextSearch = next.toString();
      navigate(
        {
          pathname: location.pathname,
          search: nextSearch ? `?${nextSearch}` : '',
          hash: options.clearHash ? '' : location.hash,
        },
        { replace: options.replace ?? true }
      );
    },
    [location.hash, location.pathname, location.search, navigate]
  );

  const navSentinelRef = useRef<HTMLDivElement | null>(null);
  const navBarRef = useRef<HTMLDivElement | null>(null);
  const [isNavStuck, setIsNavStuck] = useState(false);

  useHorizontalScrollFade(navBarRef, `admin-tabs:${activeTab}`);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    let pendingFrame = false;
    let rafId: number | null = null;

    const updateStuck = (): void => {
      pendingFrame = false;
      rafId = null;
      const sentinel = navSentinelRef.current;
      const navBar = navBarRef.current;
      if (!sentinel || !navBar) {
        return;
      }
      const nextStuck =
        window.scrollY > 0 && sentinel.getBoundingClientRect().top <= getStickyTop(navBar) + 2;
      setIsNavStuck((current) => (current === nextStuck ? current : nextStuck));
    };

    const scheduleUpdate = (): void => {
      if (pendingFrame) {
        return;
      }
      pendingFrame = true;
      const id = window.requestAnimationFrame(updateStuck);
      if (pendingFrame) {
        rafId = id;
      }
    };

    updateStuck();
    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    return (): void => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
    };
  }, []);

  const selectTab = useCallback(
    (nextTab: AdminSectionTabId) => {
      const currentParam = searchParams.get('tab');
      const alreadySelected =
        nextTab === activeTab &&
        !location.hash &&
        (currentParam === nextTab || (nextTab === 'access' && currentParam === null));
      if (alreadySelected) {
        return;
      }
      updateUrlParams(
        (params) => {
          if (nextTab === 'access') {
            params.delete('tab');
          } else {
            params.set('tab', nextTab);
          }
        },
        { replace: true, clearHash: true }
      );
      if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
        const scrollAction = (): void => scrollTabBarToTop(navSentinelRef.current, navBarRef.current);
        if (typeof window.requestAnimationFrame === 'function') {
          window.requestAnimationFrame(scrollAction);
        } else {
          scrollAction();
        }
      }
    },
    [activeTab, location.hash, searchParams, updateUrlParams]
  );

  useEffect(() => {
    centerActiveTabButton(navBarRef.current, activeTab);
  }, [activeTab]);

  const handleTabKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
      const nextTab = resolveNextKeyboardTab(event.key, currentIndex);
      if (!nextTab) {
        return;
      }
      event.preventDefault();
      selectTab(nextTab.id);
      if (typeof document !== 'undefined') {
        document.getElementById(`admin-tab-${nextTab.id}`)?.focus();
      }
    },
    [selectTab]
  );

  const handleDocsSelectId = useCallback(
    (nextId: string | null) => {
      updateUrlParams(
        (params) => {
          params.set('tab', 'system');
          if (nextId) {
            params.set('doc', nextId);
          } else {
            params.delete('doc');
          }
        },
        { replace: true, clearHash: true }
      );
    },
    [updateUrlParams]
  );

  const handleDocsKindChange = useCallback(
    (nextKind: AdminDocsKindFilter) => {
      updateUrlParams(
        (params) => {
          params.set('tab', 'system');
          if (nextKind === 'all') {
            params.delete('docsKind');
          } else {
            params.set('docsKind', nextKind);
          }
        },
        { replace: true }
      );
    },
    [updateUrlParams]
  );

  const handleDocsQueryChange = useCallback(
    (nextQuery: string) => {
      updateUrlParams(
        (params) => {
          params.set('tab', 'system');
          if (nextQuery.trim()) {
            params.set('docsQ', nextQuery);
          } else {
            params.delete('docsQ');
          }
        },
        { replace: true }
      );
    },
    [updateUrlParams]
  );

  const handleChangelogKindChange = useCallback(
    (nextKind: ChangelogKindFilter) => {
      updateUrlParams(
        (params) => {
          params.set('tab', 'system');
          if (nextKind === 'all') {
            params.delete('clKind');
          } else {
            params.set('clKind', nextKind);
          }
          params.delete('clMod');
        },
        { replace: true }
      );
    },
    [updateUrlParams]
  );

  const handleChangelogModuleChange = useCallback(
    (nextMod: string) => {
      updateUrlParams(
        (params) => {
          params.set('tab', 'system');
          if (!nextMod || nextMod === 'all') {
            params.delete('clMod');
          } else {
            params.set('clMod', nextMod);
          }
        },
        { replace: true }
      );
    },
    [updateUrlParams]
  );

  const handleChangelogCategoryChange = useCallback(
    (nextCat: ChangelogCategoryFilter) => {
      updateUrlParams(
        (params) => {
          params.set('tab', 'system');
          if (nextCat === 'all') {
            params.delete('clCat');
          } else {
            params.set('clCat', nextCat);
          }
        },
        { replace: true }
      );
    },
    [updateUrlParams]
  );

  return {
    activeTab,
    docsSelectedId,
    docsKindFilter,
    docsQuery,
    changelogKindFilter,
    changelogModuleFilter,
    changelogCategoryFilter,
    navSentinelRef,
    navBarRef,
    isNavStuck,
    selectTab,
    handleTabKeyDown,
    handleDocsSelectId,
    handleDocsKindChange,
    handleDocsQueryChange,
    handleChangelogKindChange,
    handleChangelogModuleChange,
    handleChangelogCategoryChange,
  };
}
