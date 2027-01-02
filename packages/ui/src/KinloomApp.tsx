import {
  type ArchiveBundle,
  type ArchiveDataSource,
  buildReadingDocumentPath,
  type KinloomSiteConfig,
  type OnboardingSessionResponse,
  type Pronunciation,
  parseReadingDocumentRoute,
  READING_ROUTE_PREFIX,
  type ReadingsBundle,
  type SourceReaderRequest,
  sanitizeReadingSourceId,
} from '@kinloom/core';
import type React from 'react';
import { Suspense, useEffect, useRef } from 'react';
import {
  BrowserRouter,
  MemoryRouter,
  matchPath,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import { installBrowserCompat } from './browser/browserCompat.js';
import { ensurePwaInstallCapture } from './browser/pwaInstallCapture.js';
import { AppErrorBoundary } from './components/AppErrorBoundary.js';

installBrowserCompat();
ensurePwaInstallCapture();

import { registerRoutePreloaders, schedulePrimaryRoutePrefetch } from './browser/routePreload.js';
import statusShellStyles from './components/ArchiveStatusShell.module.css';
import {
  ExplorerTopBar,
  ShellSkipLinkContext,
  ShellTopBarContext,
  SkipToContentLink,
} from './components/ExplorerTopBar.js';
import { lazyImport } from './components/lazyImport.js';
import { ScrollMemory } from './components/ScrollMemory.js';
import { hasUrlAuthErrorParam, parseInviteRoutePath } from './components/wiki/authRouteParams.js';
import type {
  ArchiveCapabilities,
  ArchiveDataLoader,
  ArchiveSession,
  InitialAuthState,
} from './context/ArchiveDataContext.js';
import { useArchiveData } from './context/ArchiveDataContext.js';
import { ArchiveProvider } from './context/ArchiveProvider.js';
import { useArchiveUiActions, useArchiveUiState } from './context/ArchiveUiContext.js';
import { ShellOnboardingDrawerContext, useOptionalOnboarding } from './context/OnboardingContext.js';
import { ViewerPerspectiveProvider } from './context/ViewerPerspectiveContext.js';
import { useDocumentTitle } from './hooks/useDocumentTitle.js';
import { useThemePreference } from './hooks/useThemePreference.js';
import { cx } from './lib/cx.js';
import type { DiscussionsClient } from './lib/discussionModel.js';
import {
  applySourceReaderParams,
  applySourceReaderPathSearch,
  areSourceReaderRequestsEqual,
} from './lib/sourceReaderUrl.js';
import { readTutorialQueryParam, stripTutorialQueryParam } from './lib/tutorialModel.js';
import { KINLOOM_VOCABULARY } from './lib/vocabulary.js';
import { PluginSlot, useKinloomPlugins } from './plugins/PluginContext.js';
import type { KinloomUiPlugin, KinloomUiPluginRoute } from './plugins/types.js';
import layoutStyles from './styles/Layout.module.css';

registerRoutePreloaders({
  '/': () => import('./pages/IndexPage.js'),
  '/places': () => import('./pages/PlacesIndexPage.js'),
  '/place/': () => import('./pages/PlacePage.js'),
  '/person/': () => import('./pages/PersonPage.js'),
  '/time': () => import('./pages/TimePage.js'),
  '/tree': () => import('./pages/TreePage.js'),
  '/map': () =>
    Promise.all([
      import('./pages/MapPage.js'),
      import('./pages/map/loadMapLibre.js').then((m) => m.loadMapLibre()),
    ]),
  '/evidence': () => import('./pages/EvidencePage.js'),
  '/kinship': () => import('./pages/KinshipPage.js'),
  '/changes': () => import('./pages/RecentChangesPage.js'),
  '/research': () => import('./pages/research/ResearchQueuePage.js'),
  '/admin': () => import('./pages/AdminPage.js'),
});

const AdminPage = lazyImport(async () => {
  const module = await import('./pages/AdminPage.js');
  return { default: module.AdminPage };
});
const AiAssistantsPage = lazyImport(async () => {
  const module = await import('./pages/AiAssistantsPage.js');
  return { default: module.AiAssistantsPage };
});
const EvidencePage = lazyImport(async () => {
  const module = await import('./pages/EvidencePage.js');
  return { default: module.EvidencePage };
});
const IndexPage = lazyImport(async () => {
  const module = await import('./pages/IndexPage.js');
  return { default: module.IndexPage };
});
const KinshipPage = lazyImport(async () => {
  const module = await import('./pages/KinshipPage.js');
  return { default: module.KinshipPage };
});
const MapPage = lazyImport(async () => {
  const module = await import('./pages/MapPage.js');
  return { default: module.MapPage };
});
const NotFoundPage = lazyImport(async () => {
  const module = await import('./pages/NotFoundPage.js');
  return { default: module.NotFoundPage };
});
const PersonPage = lazyImport(async () => {
  const module = await import('./pages/PersonPage.js');
  return { default: module.PersonPage };
});
const PlacePage = lazyImport(async () => {
  const module = await import('./pages/PlacePage.js');
  return { default: module.PlacePage };
});
const PlacesIndexPage = lazyImport(async () => {
  const module = await import('./pages/PlacesIndexPage.js');
  return { default: module.PlacesIndexPage };
});
const PodcastPage = lazyImport(async () => {
  const module = await import('./pages/PodcastPage.js');
  return { default: module.PodcastPage };
});
const PrivacyPage = lazyImport(async () => {
  const module = await import('./pages/PrivacyPage.js');
  return { default: module.PrivacyPage };
});
const RecentChangesPage = lazyImport(async () => {
  const module = await import('./pages/RecentChangesPage.js');
  return { default: module.RecentChangesPage };
});
const ResearchQueuePage = lazyImport(async () => {
  const module = await import('./pages/research/ResearchQueuePage.js');
  return { default: module.ResearchQueuePage };
});
const ShareTargetPage = lazyImport(async () => {
  const module = await import('./pages/ShareTargetPage.js');
  return { default: module.ShareTargetPage };
});
const TimePage = lazyImport(async () => {
  const module = await import('./pages/TimePage.js');
  return { default: module.TimePage };
});
const TreePage = lazyImport(async () => {
  const module = await import('./pages/TreePage.js');
  return { default: module.TreePage };
});
const LazyAuthStatusBanner = lazyImport(async () => {
  const module = await import('./components/wiki/AuthStatusBanner.js');
  return { default: module.AuthStatusBanner };
});
const LazyBlankScreenWatchdog = lazyImport(async () => {
  const module = await import('./components/BlankScreenWatchdog.js');
  return { default: module.BlankScreenWatchdog };
});
const LazyPrivateArchiveGate = lazyImport(async () => {
  const module = await import('./components/wiki/PrivateArchiveGate.js');
  return { default: module.PrivateArchiveGate };
});
const LazyShellOverlaysContent = lazyImport(async () => {
  const module = await import('./components/ShellOverlaysContent.js');
  return { default: module.ShellOverlaysContent };
});

export interface KinloomAppProps {
  siteConfig: KinloomSiteConfig;
  loader?: ArchiveDataLoader;
  dataSource?: ArchiveDataSource;
  plugins?: readonly KinloomUiPlugin[];
  baseUrl?: string;
  initialBundle?: ArchiveBundle | null;
  initialReadings?: ReadingsBundle | null;
  initialAuthState?: InitialAuthState | undefined;
  initialPronunciations?: Readonly<Record<string, Pronunciation>> | undefined;
  initialOnboarding?: OnboardingSessionResponse | undefined;
  session?: ArchiveSession | null;
  capabilities?: Partial<ArchiveCapabilities>;
  discussionsClient?: DiscussionsClient;
  /**
   * Optional MemoryRouter initial entries for unit/component tests.
   * When omitted, uses BrowserRouter with `baseUrl`.
   */
  initialEntries?: string[];
}

const RouteLoading: React.FC = () => (
  <main id="main-content" className={cx(layoutStyles, 'index-page')}>
    <output className={cx(statusShellStyles, 'archive-loading-shell')} aria-live="polite">
      <span className={cx(statusShellStyles, 'archive-loading-spinner')} aria-hidden="true" />
      <span>Loading archival view…</span>
    </output>
  </main>
);

const ShellOverlays: React.FC = () => {
  const { searchOpen, sourceReader, sourceInspector } = useArchiveUiState();
  const onboarding = useOptionalOnboarding();
  const sourceReaderOpen = sourceReader !== null;
  const sourceInspectorOpen = sourceInspector !== null;
  const checklistOpen = onboarding?.state.checklist_visibility === 'open';
  const shortcutsDialogOpen = Boolean(onboarding?.shortcutsDialogOpen);
  const tutorialModalOpen = Boolean(onboarding?.tutorialModalOpen);

  if (
    !searchOpen &&
    !sourceReaderOpen &&
    !sourceInspectorOpen &&
    !checklistOpen &&
    !shortcutsDialogOpen &&
    !tutorialModalOpen
  ) {
    return null;
  }

  return (
    <Suspense fallback={null}>
      <LazyShellOverlaysContent
        searchOpen={searchOpen}
        sourceReaderOpen={sourceReaderOpen}
        sourceInspectorOpen={sourceInspectorOpen}
        checklistOpen={checklistOpen}
        shortcutsDialogOpen={shortcutsDialogOpen}
        tutorialModalOpen={tutorialModalOpen}
      />
    </Suspense>
  );
};

interface BuiltInRouteTitleEntry {
  readonly path: string;
  readonly pageTitle: string | null;
}

const BUILT_IN_ROUTE_TITLES: readonly BuiltInRouteTitleEntry[] = [
  { path: '/', pageTitle: null },
  { path: '/people', pageTitle: null },
  { path: '/person/:slug', pageTitle: KINLOOM_VOCABULARY.nav.people },
  { path: '/places', pageTitle: KINLOOM_VOCABULARY.nav.places },
  { path: '/place/:slug', pageTitle: KINLOOM_VOCABULARY.nav.places },
  { path: '/time', pageTitle: KINLOOM_VOCABULARY.time.heading },
  { path: '/tree', pageTitle: KINLOOM_VOCABULARY.tree.pageTitleSuffix },
  { path: '/map', pageTitle: KINLOOM_VOCABULARY.map.title },
  { path: '/kinship', pageTitle: KINLOOM_VOCABULARY.kinship.heading },
  { path: '/evidence', pageTitle: KINLOOM_VOCABULARY.evidence.heading },
  { path: '/evidence/:sourceId', pageTitle: KINLOOM_VOCABULARY.evidence.heading },
  { path: '/changes', pageTitle: KINLOOM_VOCABULARY.nav.recentChanges },
  { path: '/research', pageTitle: KINLOOM_VOCABULARY.nav.researchQueue },
  { path: '/admin', pageTitle: KINLOOM_VOCABULARY.nav.siteSettings },
  { path: '/ai-assistants', pageTitle: 'Use with an AI Assistant' },
  { path: '/podcast', pageTitle: 'Family Podcast' },
  { path: '/privacy', pageTitle: 'Privacy Policy' },
  { path: '/share-target', pageTitle: 'Shared with Kinloom' },
];

type ResolvedRouteTitle =
  { readonly matched: true; readonly pageTitle: string | null } | { readonly matched: false };

function isFanTreeSearch(search: string): boolean {
  const params = new URLSearchParams(search);
  const surface = params.get('surface')?.trim().toLowerCase();
  const view = params.get('view')?.trim().toLowerCase();
  return surface === 'fan' || view === 'fan';
}

function resolveRoutePageTitle(
  pathname: string,
  search: string,
  pluginRoutes: readonly KinloomUiPluginRoute[]
): ResolvedRouteTitle {
  for (const entry of BUILT_IN_ROUTE_TITLES) {
    if (matchPath({ path: entry.path, end: true }, pathname)) {
      if (entry.path === '/tree' && isFanTreeSearch(search)) {
        return { matched: true, pageTitle: KINLOOM_VOCABULARY.tree.fanPageTitleSuffix };
      }
      return { matched: true, pageTitle: entry.pageTitle };
    }
  }
  for (const route of pluginRoutes) {
    if (matchPath({ path: route.path, end: true }, pathname)) {
      const label = route.pageTitle?.trim() || route.navLabel?.trim() || null;
      return { matched: true, pageTitle: label };
    }
  }
  return { matched: false };
}

const RouteDocumentTitle: React.FC<{
  readonly pathname: string;
  readonly search: string;
  readonly siteTitle: string;
}> = ({ pathname, search, siteTitle }) => {
  const { routes: pluginRoutes } = useKinloomPlugins();
  const resolved = resolveRoutePageTitle(pathname, search, pluginRoutes);
  useDocumentTitle(resolved.matched ? resolved.pageTitle : undefined, {
    siteTitle,
    enabled: resolved.matched,
  });
  return null;
};

function useRouteOnboardingSignals(pathname: string): void {
  const onboarding = useOptionalOnboarding();
  const recordSignal = onboarding?.recordSignal;
  useEffect(() => {
    if (!recordSignal) {
      return;
    }
    if (pathname.startsWith('/person/')) {
      recordSignal('person_visit');
    } else if (pathname === '/changes') {
      recordSignal('changes_visit');
    }
  }, [pathname, recordSignal]);
}

function shouldTriggerAutoOpen(
  onboarding: ReturnType<typeof useOptionalOnboarding>,
  searchOpen: boolean
): boolean {
  return Boolean(
    onboarding?.openTutorial &&
      onboarding.hydrated &&
      onboarding.shouldAutoOpenTutorialModal &&
      !searchOpen &&
      !onboarding.shortcutsDialogOpen &&
      !onboarding.tutorialModalOpen
  );
}

function useTutorialAutoOpen(sessionKey: string, searchOpen: boolean): void {
  const onboarding = useOptionalOnboarding();
  const autoOpenedForSessionRef = useRef<string | null>(null);
  const openTutorial = onboarding?.openTutorial;
  const canAutoOpen = shouldTriggerAutoOpen(onboarding, searchOpen);

  useEffect(() => {
    if (!canAutoOpen || !openTutorial || autoOpenedForSessionRef.current === sessionKey) {
      return;
    }
    autoOpenedForSessionRef.current = sessionKey;
    openTutorial({ autoOpened: true });
  }, [canAutoOpen, openTutorial, sessionKey]);
}

function findAuthorizedTutorialChapter(
  search: string,
  chapters: readonly { readonly id: string }[] | undefined
): string | null {
  const requestedId = readTutorialQueryParam(search);
  if (!requestedId || !chapters) {
    return null;
  }
  return chapters.some((chapter) => chapter.id === requestedId) ? requestedId : null;
}

function useSourceReaderUrlSync(): void {
  const location = useLocation();
  const navigate = useNavigate();
  const { sourceReader } = useArchiveUiState();
  const { openSourceReader, closeSourceReader } = useArchiveUiActions();
  const lastWrittenLocationRef = useRef<string | null>(null);
  const prevSourceReaderRef = useRef(sourceReader);
  const locationRef = useRef(location);

  useEffect(() => {
    locationRef.current = location;
  }, [location]);

  // Hydrate or close SourceReaderDrawer when URL path or search changes externally (load, reload, navigation).
  useEffect(() => {
    const currentKey = `${location.pathname}${location.search}`;
    if (lastWrittenLocationRef.current === currentKey) {
      lastWrittenLocationRef.current = null;
      return;
    }
    lastWrittenLocationRef.current = null;
    const parsed = parseReadingDocumentRoute(location.pathname, location.search);
    if (parsed) {
      const request: SourceReaderRequest = {
        sourceId: parsed.sourceId,
        ...(parsed.page !== undefined ? { page: parsed.page } : {}),
        ...(parsed.highlightQuery !== undefined ? { highlightQuery: parsed.highlightQuery } : {}),
      };
      if (!areSourceReaderRequestsEqual(request, prevSourceReaderRef.current)) {
        openSourceReader(request);
      }
    } else if (prevSourceReaderRef.current !== null) {
      closeSourceReader();
    }
  }, [location.pathname, location.search, openSourceReader, closeSourceReader]);

  // Sync SourceReaderDrawer open/update/close transitions back to canonical /evidence/:sourceId
  // paths on evidence routes, or query parameters on non-evidence overlay routes.
  useEffect(() => {
    const prev = prevSourceReaderRef.current;
    prevSourceReaderRef.current = sourceReader;
    if (areSourceReaderRequestsEqual(prev, sourceReader)) {
      return;
    }
    const currentLocation = locationRef.current;
    const cleanPathname = currentLocation.pathname.replace(/\/+$/, '') || '/';
    const isEvidenceRoute =
      cleanPathname === READING_ROUTE_PREFIX || cleanPathname.startsWith(`${READING_ROUTE_PREFIX}/`);

    let nextPathname = currentLocation.pathname;
    let nextSearch: string;
    if (isEvidenceRoute) {
      const safeSourceId = sourceReader ? sanitizeReadingSourceId(sourceReader.sourceId) : undefined;
      if (sourceReader && safeSourceId) {
        nextPathname = buildReadingDocumentPath({ sourceId: safeSourceId });
        nextSearch = applySourceReaderPathSearch(currentLocation.search, {
          sourceId: safeSourceId,
          page: sourceReader.page,
          highlightQuery: sourceReader.highlightQuery,
        });
      } else {
        nextPathname = READING_ROUTE_PREFIX;
        nextSearch = applySourceReaderPathSearch(currentLocation.search, null);
      }
    } else {
      nextSearch = applySourceReaderParams(
        currentLocation.search,
        sourceReader
          ? {
              sourceId: sourceReader.sourceId,
              page: sourceReader.page,
              highlightQuery: sourceReader.highlightQuery,
            }
          : null
      );
    }

    if (nextPathname !== currentLocation.pathname || nextSearch !== currentLocation.search) {
      lastWrittenLocationRef.current = `${nextPathname}${nextSearch}`;
      navigate(
        {
          pathname: nextPathname,
          search: nextSearch,
          hash: currentLocation.hash,
        },
        { replace: true }
      );
    }
  }, [sourceReader, navigate]);
}

function useTutorialQueryParamSync(): void {
  const location = useLocation();
  const navigate = useNavigate();
  const onboarding = useOptionalOnboarding();
  const openedRef = useRef<boolean>(false);
  const openTutorial = onboarding?.openTutorial;
  const ensureTutorialCatalogLoaded = onboarding?.ensureTutorialCatalogLoaded;
  const tutorialOpen = Boolean(onboarding?.tutorialModalOpen);
  const prevTutorialOpenRef = useRef<boolean>(tutorialOpen);
  const requestedTutorialParam = readTutorialQueryParam(location.search);
  const chapterId = findAuthorizedTutorialChapter(location.search, onboarding?.tutorialCatalog.chapters);

  useEffect(() => {
    if (requestedTutorialParam && ensureTutorialCatalogLoaded) {
      ensureTutorialCatalogLoaded();
    }
  }, [requestedTutorialParam, ensureTutorialCatalogLoaded]);

  useEffect(() => {
    if (openTutorial && chapterId && !openedRef.current) {
      openedRef.current = true;
      openTutorial({ chapterId, autoOpened: false });
    }
  }, [openTutorial, chapterId]);

  useEffect(() => {
    if (!chapterId && !tutorialOpen) {
      openedRef.current = false;
    }
  }, [chapterId, tutorialOpen]);

  useEffect(() => {
    const wasOpen = prevTutorialOpenRef.current;
    prevTutorialOpenRef.current = tutorialOpen;
    if (!wasOpen || tutorialOpen || !openedRef.current) {
      return;
    }
    if (readTutorialQueryParam(location.search) !== null) {
      navigate(
        {
          pathname: location.pathname,
          search: stripTutorialQueryParam(location.search),
          hash: location.hash,
        },
        { replace: true }
      );
    } else {
      openedRef.current = false;
    }
  }, [tutorialOpen, location.pathname, location.search, location.hash, navigate]);
}

type PrivateGateOutcome =
  { kind: 'redirect'; to: string } | { kind: 'gate'; inviteToken?: string; inviteNextPath?: string } | null;

function resolvePrivateGateOutcome(params: {
  inviteRoute: ReturnType<typeof parseInviteRoutePath>;
  session: ArchiveSession | null;
  loading: boolean;
  bundle: ArchiveBundle | null;
  supportsPrivateAuth: boolean;
}): PrivateGateOutcome {
  const { inviteRoute, session, loading, bundle, supportsPrivateAuth } = params;
  if (inviteRoute) {
    if (session?.principal_kind === 'user' || session?.principal_kind === 'invite_viewer') {
      return { kind: 'redirect', to: inviteRoute.nextPath };
    }
    if (session !== null && supportsPrivateAuth) {
      return { kind: 'gate', inviteToken: inviteRoute.token, inviteNextPath: inviteRoute.nextPath };
    }
  }
  if (!loading && bundle === null && session?.principal_kind === 'anonymous' && supportsPrivateAuth) {
    return { kind: 'gate' };
  }
  return null;
}

const ArchiveRoutes: React.FC = () => {
  const { routes: pluginRoutes } = useKinloomPlugins();
  return (
    <Routes>
      <Route path="/" element={<IndexPage />} />
      <Route path="/people" element={<Navigate to="/" replace />} />
      <Route path="/person/:slug" element={<PersonPage />} />
      <Route path="/places" element={<PlacesIndexPage />} />
      <Route path="/place/:slug" element={<PlacePage />} />
      <Route path="/time" element={<TimePage />} />
      <Route path="/tree" element={<TreePage />} />
      <Route path="/map" element={<MapPage />} />
      <Route path="/kinship" element={<KinshipPage />} />
      <Route path="/evidence" element={<EvidencePage />} />
      <Route path="/evidence/:sourceId" element={<EvidencePage />} />
      <Route path="/changes" element={<RecentChangesPage />} />
      <Route path="/research" element={<ResearchQueuePage />} />
      <Route path="/admin" element={<AdminPage />} />
      <Route path="/ai-assistants" element={<AiAssistantsPage />} />
      <Route path="/podcast" element={<PodcastPage />} />
      <Route path="/privacy" element={<PrivacyPage />} />
      <Route path="/share-target" element={<ShareTargetPage />} />
      {pluginRoutes.map((route) => {
        const PluginComponent = route.component;
        return (
          <Route key={`${route.pluginId}:${route.path}`} path={route.path} element={<PluginComponent />} />
        );
      })}
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
};

function isCanvasChromeCollapsibleRoute(pathname: string, search: string): boolean {
  const cleanPathname = pathname.replace(/\/+$/, '') || '/';
  return cleanPathname === '/map' || (cleanPathname === '/tree' && !isFanTreeSearch(search));
}

function shouldMountAppShellTopBar(params: {
  isPrivacyRoute: boolean;
  bundle: ArchiveBundle | null;
  session: ArchiveSession | null;
}): boolean {
  return !(params.isPrivacyRoute && params.bundle === null && params.session?.principal_kind === 'anonymous');
}

const RoutedAppShell: React.FC<{ siteTitle: string; baseUrl: string }> = ({ siteTitle, baseUrl }) => {
  const location = useLocation();
  const { bundle, loading, session, authProviders, dataSource } = useArchiveData();
  const { searchOpen } = useArchiveUiState();

  const supportsPrivateAuth = Boolean(
    dataSource.requestMagicLink || authProviders.google || authProviders.magicLink
  );
  const inviteRoute = parseInviteRoutePath(location.pathname, location.search);
  const gateOutcome = resolvePrivateGateOutcome({
    inviteRoute,
    session,
    loading,
    bundle,
    supportsPrivateAuth,
  });
  const sessionKey = session?.principal_kind === 'user' ? (session.email ?? 'user') : 'anon';

  const isGated = gateOutcome?.kind === 'gate';
  const isPrivacyRoute = Boolean(matchPath('/privacy', location.pathname));

  useEffect(() => {
    void import('./browser/shareIntakeStore.js')
      .then((module) => module.pruneExpiredShareIntake())
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (isGated) {
      return undefined;
    }
    return schedulePrimaryRoutePrefetch();
  }, [isGated]);

  useRouteOnboardingSignals(location.pathname);
  useTutorialAutoOpen(sessionKey, searchOpen || isGated);
  useTutorialQueryParamSync();
  useSourceReaderUrlSync();

  if (gateOutcome?.kind === 'redirect') {
    return <Navigate to={gateOutcome.to} replace />;
  }
  if (isGated) {
    return (
      <Suspense fallback={null}>
        <LazyBlankScreenWatchdog />
        {isPrivacyRoute ? (
          <PrivacyPage gated />
        ) : (
          <LazyPrivateArchiveGate
            inviteToken={gateOutcome.inviteToken}
            inviteNextPath={gateOutcome.inviteNextPath}
            locationPath={`${location.pathname}${location.search}`}
          />
        )}
      </Suspense>
    );
  }

  const shouldMountAuthStatusBanner = Boolean(
    supportsPrivateAuth ||
      dataSource.logout ||
      session?.principal_kind === 'invite_viewer' ||
      hasUrlAuthErrorParam(location.search)
  );
  const canvasChromeCollapsible = isCanvasChromeCollapsibleRoute(location.pathname, location.search);
  const shouldMountShellTopBar = shouldMountAppShellTopBar({ isPrivacyRoute, bundle, session });

  return (
    <ShellSkipLinkContext.Provider value={shouldMountShellTopBar}>
      <ShellTopBarContext.Provider value={shouldMountShellTopBar}>
        <ShellOnboardingDrawerContext.Provider value={true}>
          <Suspense fallback={null}>
            <LazyBlankScreenWatchdog />
          </Suspense>
          {shouldMountShellTopBar && <SkipToContentLink />}
          {shouldMountAuthStatusBanner && (
            <Suspense fallback={null}>
              <LazyAuthStatusBanner />
            </Suspense>
          )}
          {shouldMountShellTopBar && (
            <ExplorerTopBar canvasChromeCollapsible={canvasChromeCollapsible} isShellHost />
          )}
          <AppErrorBoundary resetKey={location.pathname} siteTitle={siteTitle} baseUrl={baseUrl}>
            <RouteDocumentTitle pathname={location.pathname} search={location.search} siteTitle={siteTitle} />
            <ScrollMemory />
            <Suspense fallback={<RouteLoading />}>
              <ArchiveRoutes />
            </Suspense>
          </AppErrorBoundary>
          <ShellOverlays />
          <PluginSlot name="appShell" className={'kinloom-app-shell-slot'} />
        </ShellOnboardingDrawerContext.Provider>
      </ShellTopBarContext.Provider>
    </ShellSkipLinkContext.Provider>
  );
};

export const KinloomApp: React.FC<KinloomAppProps> = ({
  siteConfig,
  loader,
  dataSource,
  plugins,
  baseUrl,
  initialBundle,
  initialReadings,
  initialAuthState,
  initialPronunciations,
  initialOnboarding,
  session,
  capabilities,
  discussionsClient,
  initialEntries,
}) => {
  useThemePreference();
  const resolvedBase = baseUrl ?? ((typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) || '/');
  const routerBasename = resolvedBase.replace(/\/$/, '') || '/';

  useEffect(() => {
    if (initialEntries || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }
    void import('./browser/registerServiceWorker.js')
      .then(({ registerKinloomServiceWorker }) => registerKinloomServiceWorker({ baseUrl: resolvedBase }))
      .catch(() => {
        // Ignore transient dynamic-import errors during offline navigation.
      });
  }, [initialEntries, resolvedBase]);

  const rootStyle: React.CSSProperties | undefined =
    siteConfig.theme?.accent || siteConfig.theme?.accentDark
      ? ({
          ...(siteConfig.theme.accent ? { '--site-accent-light': siteConfig.theme.accent } : {}),
          ...(siteConfig.theme.accentDark ? { '--site-accent-dark': siteConfig.theme.accentDark } : {}),
        } as React.CSSProperties)
      : undefined;

  const shell = <RoutedAppShell siteTitle={siteConfig.site.title} baseUrl={resolvedBase} />;

  return (
    <div className={cx(statusShellStyles, 'kinloom-app')} style={rootStyle}>
      <AppErrorBoundary siteTitle={siteConfig.site.title} baseUrl={resolvedBase}>
        <ArchiveProvider
          siteConfig={siteConfig}
          loader={loader}
          dataSource={dataSource}
          plugins={plugins}
          baseUrl={resolvedBase}
          initialBundle={initialBundle}
          initialReadings={initialReadings}
          initialAuthState={initialAuthState}
          initialPronunciations={initialPronunciations}
          initialOnboarding={initialOnboarding}
          session={session}
          capabilities={capabilities}
          discussionsClient={discussionsClient}
        >
          <ViewerPerspectiveProvider>
            {initialEntries ? (
              <MemoryRouter initialEntries={initialEntries}>{shell}</MemoryRouter>
            ) : (
              <BrowserRouter basename={routerBasename}>{shell}</BrowserRouter>
            )}
          </ViewerPerspectiveProvider>
        </ArchiveProvider>
      </AppErrorBoundary>
    </div>
  );
};
