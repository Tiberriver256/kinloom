import type { Person, Place } from '@kinloom/core';
import type { useArchiveData } from '../../context/ArchiveDataContext.js';
import type { useArchiveUi } from '../../context/ArchiveUiContext.js';
import type { useOptionalOnboarding } from '../../context/OnboardingContext.js';
import { isRedactedLivingPlaceholder } from '../../lib/archivalTreeModel.js';
import { resolveCalendarFeedSupport, resolvePodcastFeedSupport } from '../../lib/feedSupport.js';
import { isPluginNavRouteActive } from '../../lib/pluginNav.js';
import { trackedImport } from '../../lib/trackedImport.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import type { KinloomUiPluginRoute } from '../../plugins/types.js';
import type { useTopBarMenuState } from './useTopBarController.js';

let globalSearchModalPreloaded = false;

export function preloadGlobalSearchModalOnce(): void {
  if (globalSearchModalPreloaded) {
    return;
  }
  globalSearchModalPreloaded = true;
  void trackedImport(() => import('../GlobalSearchModal.js'));
}

export function isSearchTriggerTarget(target: EventTarget | null): boolean {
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
  '/research': { id: 'research', label: KINLOOM_VOCABULARY.nav.researchQueue, inDesktopAccountMenu: true },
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

export function hasActiveTopBarOverlay(params: {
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
      onboarding?.shortcutsDialogOpen ||
      onboarding?.state.checklist_visibility === 'open'
  );
}

function decodeRouteSlug(rawSlug: string): string | null {
  try {
    return decodeURIComponent(rawSlug);
  } catch {
    return null;
  }
}

export interface ResolveSharePageContextOptions {
  readonly shareModalMode: 'archive' | 'page' | null;
  readonly pathname: string;
  readonly search: string;
  readonly peopleBySlug: ReadonlyMap<string, Person>;
  readonly placesBySlug: ReadonlyMap<string, Place>;
  readonly peopleById?: ReadonlyMap<string, Person> | undefined;
}

export interface SharePageContext {
  readonly targetPath: string;
  readonly pageTitle?: string;
  readonly isLiving: boolean;
}

export function resolveSharePageContext(options: ResolveSharePageContextOptions): SharePageContext {
  const { shareModalMode, pathname, search, peopleBySlug, placesBySlug, peopleById } = options;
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

export function deriveTopBarSessionState(params: {
  session: ReturnType<typeof useArchiveData>['session'];
  bundle: ReturnType<typeof useArchiveData>['bundle'];
  dataSource: ReturnType<typeof useArchiveData>['dataSource'];
  canonicalUrl?: string | null | undefined;
  pathname: string;
  inviteBannerVisible: boolean;
}) {
  const isSignedInMember = Boolean(params.session?.authenticated && params.session.principal_kind === 'user');
  const isInviteViewer = Boolean(params.session && params.session.principal_kind === 'invite_viewer');
  const isShareableSubpage = params.pathname !== '/' && !params.pathname.startsWith('/admin');
  const memberLabel = params.session?.displayName || params.session?.email || 'Member';
  const canShowTopBarShare = isSignedInMember || params.bundle?.meta.build_mode !== 'private';
  const supportsCalendarFeeds = resolveCalendarFeedSupport(
    params.dataSource,
    params.canonicalUrl
  ).supportsCalendarFeeds;
  const supportsPodcastFeeds = resolvePodcastFeedSupport(
    params.dataSource,
    params.canonicalUrl
  ).supportsPodcastFeeds;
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
