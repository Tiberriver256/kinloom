import type { useArchiveData } from '../../context/ArchiveDataContext.js';
import type { ArchiveUiStateValue } from '../../context/ArchiveUiContext.js';
import type { useOptionalOnboarding } from '../../context/OnboardingContext.js';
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
  const staticMatch =
    STATIC_OVERFLOW_SECTIONS[pathname] ??
    (pathname.startsWith('/evidence/') ? STATIC_OVERFLOW_SECTIONS['/evidence'] : undefined);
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
  ui: Pick<ArchiveUiStateValue, 'searchOpen' | 'sourceReader' | 'sourceInspector'>;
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
      menus.iosInstallGuideOpen ||
      ui.searchOpen ||
      ui.sourceReader !== null ||
      ui.sourceInspector !== null ||
      onboarding?.tutorialModalOpen ||
      onboarding?.shortcutsDialogOpen ||
      onboarding?.state.checklist_visibility === 'open'
  );
}

export function deriveTopBarSessionState(params: {
  session: ReturnType<typeof useArchiveData>['session'];
  bundle: ReturnType<typeof useArchiveData>['bundle'];
  capabilities?: ReturnType<typeof useArchiveData>['capabilities'] | undefined;
  dataSource: ReturnType<typeof useArchiveData>['dataSource'];
  canonicalUrl?: string | null | undefined;
  pathname: string;
  inviteBannerVisible: boolean;
}) {
  const isSignedInMember = Boolean(params.session?.authenticated && params.session.principal_kind === 'user');
  const isInviteViewer = Boolean(params.session && params.session.principal_kind === 'invite_viewer');
  const isShareableSubpage = params.pathname !== '/' && !params.pathname.startsWith('/admin');
  const memberLabel = params.session?.displayName || params.session?.email || 'Member';
  const isPrivateArchive = params.bundle?.meta.build_mode === 'private';
  const canShowTopBarShare = isSignedInMember || !isPrivateArchive;
  const canCreateInvites = params.capabilities?.canCreateInvites ?? isSignedInMember;
  const canInviteFamily = Boolean(
    isPrivateArchive && canCreateInvites && Boolean(params.dataSource.getOrCreatePersonalShareInvite)
  );
  const topBarShareLabel = isShareableSubpage
    ? 'Share this page'
    : canInviteFamily
      ? 'Invite family'
      : 'Share archive';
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
    canInviteFamily,
    topBarShareLabel,
    supportsCalendarFeeds,
    supportsPodcastFeeds,
    canOpenCalendar,
    showInviteSignIn,
  };
}
