import { buildPersonThumbMap } from '@kinloom/core';
import type React from 'react';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import atomStyles from '../components/Atoms.module.css';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { KinloomFooter } from '../components/KinloomFooter.js';
import { lazyImport } from '../components/lazyImport.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useOptionalOnboarding } from '../context/OnboardingContext.js';
import { cx, joinClasses } from '../lib/cx.js';
import type { PeopleDirectoryView } from '../lib/peopleDirectoryModel.js';
import {
  buildDirectoryUrlParams,
  buildPeopleDirectoryArchiveBase,
  buildPeopleDirectoryModel,
  parseDirectoryFilterUrlParams,
  resolveArchiveFrontispiece,
} from '../lib/peopleDirectoryModel.js';
import { trackedImport } from '../lib/trackedImport.js';
import { formatReaderLoadError } from '../lib/vocabulary.js';
import { PluginSlot } from '../plugins/PluginContext.js';
import controlStyles from '../styles/Controls.module.css';
import layoutStyles from '../styles/Layout.module.css';
import indexStyles from './IndexPage.module.css';
import { ArchiveFrontispiece } from './index/ArchiveFrontispiece.js';
import { IndexDirectoryContent } from './index/IndexDirectoryContent.js';
import { IndexFilterBar } from './index/IndexFilterBar.js';

const VIRTUALIZE_PEOPLE_THRESHOLD = 150;

const lazyNamed = <K extends string, P>(
  load: () => Promise<Record<K, React.ComponentType<P>>>,
  key: K
): React.LazyExoticComponent<React.ComponentType<P>> =>
  lazyImport(async () => ({ default: (await load())[key] }));

const LazyCreateEntityModal = lazyNamed(
  () => import('../components/wiki/CreateEntityModal.js'),
  'CreateEntityModal'
);
const LazyOnboardingChecklistCard = lazyNamed(
  () => import('../components/OnboardingChecklistCard.js'),
  'OnboardingChecklistCard'
);
const LazySubscribeCalendarModal = lazyNamed(
  () => import('../components/SubscribeCalendarModal.js'),
  'SubscribeCalendarModal'
);
const LazySignInModal = lazyNamed(() => import('../components/wiki/SignInModal.js'), 'SignInModal');
const LazyArchiveLoadingState = lazyNamed(
  () => import('../components/ArchiveLoadingState.js'),
  'ArchiveLoadingState'
);

const IndexArchiveLoading: React.FC = () => (
  <Suspense
    fallback={
      <div
        data-testid="archive-loading-state"
        data-revealed="false"
        aria-busy="true"
        style={{ minHeight: 320 }}
      >
        <output aria-live="polite" aria-atomic="true" className="visually-hidden" />
      </div>
    }
  >
    <LazyArchiveLoadingState />
  </Suspense>
);

const IndexErrorBanner: React.FC<{ readonly error: string; readonly onRetry: () => void }> = ({
  error,
  onRetry,
}) => (
  <div className={cx(indexStyles, 'index-error-banner')}>
    <p>{formatReaderLoadError(error, 'Unable to load archive records right now.')}</p>
    <button
      type="button"
      className={joinClasses(cx(controlStyles, 'pill-btn'), cx(indexStyles, 'index-empty-action-btn'))}
      onClick={onRetry}
    >
      Try again
    </button>
  </div>
);

const IndexBranchContextBar: React.FC<{
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
}> = ({ id, label, description }) => (
  <div className={cx(indexStyles, 'index-branch-context')}>
    <span className={cx(indexStyles, 'index-branch-description')}>
      {description || `Showing the ${label} branch.`}
    </span>
    <Link to={`/tree?branch=${encodeURIComponent(id)}`} className={cx(atomStyles, 'ink-link-btn')}>
      View branch in Family Tree →
    </Link>
  </div>
);

const IndexArchiveUtilityBar: React.FC<{
  readonly filteredCount: number;
  readonly publicCount: number;
  readonly exportStatus: string;
  readonly onExport: () => void;
  readonly onOpenCalendar?: (() => void) | undefined;
  readonly supportsCalendarFeeds?: boolean | undefined;
}> = ({
  filteredCount,
  publicCount,
  exportStatus,
  onExport,
  onOpenCalendar,
  supportsCalendarFeeds = false,
}) => (
  <>
    <div className={cx(indexStyles, 'index-archive-utility-bar')}>
      <span className={cx(indexStyles, 'index-archive-utility-summary')}>
        Showing {filteredCount} of {publicCount} {publicCount === 1 ? 'person' : 'people'}
      </span>
      <div className={cx(indexStyles, 'index-archive-utility-actions')}>
        {onOpenCalendar && (
          <button
            type="button"
            className={cx(atomStyles, 'ink-link-btn')}
            data-testid="index-subscribe-calendar-btn"
            onClick={onOpenCalendar}
            title={
              supportsCalendarFeeds
                ? 'Subscribe to recurring family birthdays, anniversaries, and memorials in your calendar app'
                : 'Export recurring family birthdays, anniversaries, and memorials as an .ics calendar file'
            }
          >
            {supportsCalendarFeeds ? 'Subscribe to Calendar' : 'Export Calendar (.ics)'}
          </button>
        )}
        <button
          type="button"
          className={joinClasses(cx(atomStyles, 'ink-link-btn'), cx(indexStyles, 'index-export-link'))}
          disabled={filteredCount === 0}
          onClick={onExport}
          title="Download a family tree file of the relatives currently shown"
        >
          Export GEDCOM ({filteredCount})
        </button>
      </div>
    </div>
    {exportStatus && (
      <output aria-live="polite" className={cx(indexStyles, 'index-export-status')}>
        {exportStatus}
      </output>
    )}
  </>
);

const IndexPageModals: React.FC<{
  readonly canEdit: boolean;
  readonly createOpen: boolean;
  readonly calendarOpen: boolean;
  readonly signInOpen: boolean;
  readonly inviteLabel: string | undefined;
  readonly onCloseCreate: () => void;
  readonly onCloseCalendar: () => void;
  readonly onCloseSignIn: () => void;
}> = ({
  canEdit,
  createOpen,
  calendarOpen,
  signInOpen,
  inviteLabel,
  onCloseCreate,
  onCloseCalendar,
  onCloseSignIn,
}) => (
  <>
    {canEdit && createOpen && (
      <Suspense fallback={null}>
        <LazyCreateEntityModal open={createOpen} onClose={onCloseCreate} />
      </Suspense>
    )}
    {calendarOpen && (
      <Suspense fallback={null}>
        <LazySubscribeCalendarModal open={calendarOpen} onClose={onCloseCalendar} />
      </Suspense>
    )}
    {signInOpen && (
      <Suspense fallback={null}>
        <LazySignInModal open={signInOpen} inviteLabel={inviteLabel} onClose={onCloseSignIn} />
      </Suspense>
    )}
  </>
);

function readDirectoryUrlParams(searchParams: URLSearchParams): {
  readonly urlQuery: string;
  readonly rawView: PeopleDirectoryView;
  readonly rawBranch: string;
  readonly onlyWithPhotos: boolean;
} {
  const rawPhotos = searchParams.get('photos');
  return {
    urlQuery: searchParams.get('q') ?? '',
    rawView: searchParams.get('view') === 'az' ? 'az' : 'era',
    rawBranch: searchParams.get('branch') ?? 'all',
    onlyWithPhotos: rawPhotos === '1' || rawPhotos === 'true',
  };
}

export const IndexPage: React.FC = () => {
  const {
    siteConfig,
    baseUrl,
    bundle,
    placesById,
    sourcesById,
    session,
    capabilities,
    dataSource,
    loading,
    error,
    reloadArchive,
  } = useArchiveData();
  const onboarding = useOptionalOnboarding();
  const [searchParams, setSearchParams] = useSearchParams();
  const { urlQuery, rawView, rawBranch, onlyWithPhotos } = readDirectoryUrlParams(searchParams);

  const [queryInput, setQueryInput] = useState<string>(urlQuery);
  const [prevUrlQuery, setPrevUrlQuery] = useState<string>(urlQuery);
  if (urlQuery !== prevUrlQuery) {
    setPrevUrlQuery(urlQuery);
    if (queryInput.trim() !== urlQuery.trim()) {
      setQueryInput(urlQuery);
    }
  }

  const [exportStatus, setExportStatus] = useState<string>('');
  const exportStatusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef<boolean>(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (exportStatusTimerRef.current !== null) {
        clearTimeout(exportStatusTimerRef.current);
        exportStatusTimerRef.current = null;
      }
    };
  }, []);
  const [createOpen, setCreateOpen] = useState<boolean>(false);
  const [calendarOpen, setCalendarOpen] = useState<boolean>(false);
  const [signInOpen, setSignInOpen] = useState<boolean>(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState<boolean>(false);
  const [expandedSectionIds, setExpandedSectionIds] = useState<ReadonlySet<string>>(() => new Set());
  const [livingExpanded, setLivingExpanded] = useState<boolean>(false);

  const personThumbMap = useMemo(
    () => (bundle ? buildPersonThumbMap(bundle) : new Map<string, string>()),
    [bundle]
  );
  const frontispiece = useMemo(() => resolveArchiveFrontispiece(siteConfig, bundle), [siteConfig, bundle]);
  const archiveBase = useMemo(
    () => buildPeopleDirectoryArchiveBase({ bundle, siteConfig, placesById }),
    [bundle, siteConfig, placesById]
  );
  const model = useMemo(
    () =>
      buildPeopleDirectoryModel({
        bundle,
        siteConfig,
        placesById,
        archiveBase,
        filter: { view: rawView, branch: rawBranch, onlyWithPhotos, query: queryInput },
      }),
    [bundle, siteConfig, placesById, archiveBase, rawView, rawBranch, onlyWithPhotos, queryInput]
  );
  const { view, branch } = useMemo(
    () => parseDirectoryFilterUrlParams(searchParams, model.populatedBranches),
    [searchParams, model.populatedBranches]
  );
  const activeBranchConfig = useMemo(
    () => (branch !== 'all' ? model.populatedBranches.find((b) => b.id === branch) : undefined),
    [branch, model.populatedBranches]
  );

  const resetExpanded = (): void => {
    setExpandedSectionIds(new Set());
    setLivingExpanded(false);
  };

  const updateDirectoryParams = (
    patch: Parameters<typeof buildDirectoryUrlParams>[1],
    replace = false
  ): void => {
    setSearchParams((prev) => buildDirectoryUrlParams(prev, patch), { replace });
  };

  const handleViewChange = (nextView: PeopleDirectoryView): void => {
    setMobileFiltersOpen(false);
    if (nextView === view) {
      return;
    }
    resetExpanded();
    updateDirectoryParams({ view: nextView });
  };

  const handleBranchChange = (nextBranch: string): void => {
    if (nextBranch === branch) {
      return;
    }
    resetExpanded();
    updateDirectoryParams({ branch: nextBranch });
  };

  const handleQueryChange = (nextQuery: string): void => {
    setQueryInput(nextQuery);
    updateDirectoryParams({ query: nextQuery }, true);
  };

  const handleTogglePhotos = (): void => {
    resetExpanded();
    updateDirectoryParams({ onlyWithPhotos: !onlyWithPhotos });
  };

  const handleClearFilters = (): void => {
    setQueryInput('');
    resetExpanded();
    setMobileFiltersOpen(false);
    updateDirectoryParams({ branch: 'all', query: '', onlyWithPhotos: false });
  };

  const handleExportFilteredGedcom = (): void => {
    if (!bundle) {
      return;
    }
    const updateExportStatus = (nextStatus: string): void => {
      if (!isMountedRef.current) {
        return;
      }
      setExportStatus(nextStatus);
      if (exportStatusTimerRef.current !== null) {
        clearTimeout(exportStatusTimerRef.current);
      }
      exportStatusTimerRef.current = setTimeout(() => {
        exportStatusTimerRef.current = null;
        if (isMountedRef.current) {
          setExportStatus('');
        }
      }, 4000);
    };
    const relativeCount = model.filteredPeople.length;
    if (relativeCount === 0) {
      return;
    }
    updateExportStatus(`Exported ${relativeCount} relative${relativeCount === 1 ? '' : 's'} to GEDCOM`);
    void trackedImport(() => import('./index/indexExportHelpers.js')).then(({ exportFilteredGedcom }) => {
      exportFilteredGedcom({
        bundle,
        model,
        siteConfig,
        placesById,
        sourcesById,
        branch,
        activeBranchLabel: activeBranchConfig?.label ?? null,
        onlyWithPhotos,
        query: queryInput,
        view,
        onStatus: updateExportStatus,
      });
    });
  };

  const openCreate = (): void => {
    setCreateOpen(true);
  };
  return (
    <div>
      <ExplorerTopBar />
      <main
        id="main-content"
        className={joinClasses(cx(layoutStyles, 'index-page'), cx(indexStyles, 'index-page-main'))}
      >
        <ArchiveFrontispiece
          frontispiece={frontispiece}
          baseUrl={baseUrl}
          canEdit={capabilities.canEdit}
          onAddPerson={openCreate}
        />

        <PluginSlot name="indexHero" />
        {onboarding &&
          (onboarding.role === 'viewer' || onboarding.role === 'editor') &&
          onboarding.state.checklist_visibility !== 'dismissed' && (
            <Suspense fallback={null}>
              <LazyOnboardingChecklistCard
                surface="index"
                onRequestSignIn={() => {
                  setSignInOpen(true);
                }}
              />
            </Suspense>
          )}

        {loading && !bundle && <IndexArchiveLoading />}
        {error && <IndexErrorBanner error={error} onRetry={reloadArchive} />}

        {bundle ? (
          <>
            <IndexFilterBar
              familyName={siteConfig.site.familyName}
              view={view}
              branch={branch}
              query={queryInput}
              onlyWithPhotos={onlyWithPhotos}
              hasActiveFilters={model.activeFilterCount > 0}
              showBranchSelector={model.populatedBranches.length > 1}
              model={model}
              mobileFiltersOpen={mobileFiltersOpen}
              onSetMobileFiltersOpen={setMobileFiltersOpen}
              onViewChange={handleViewChange}
              onBranchChange={handleBranchChange}
              onQueryChange={handleQueryChange}
              onQueryTrim={() => {
                setQueryInput(queryInput.trim());
              }}
              onTogglePhotos={handleTogglePhotos}
              onClearFilters={handleClearFilters}
            />

            {activeBranchConfig && (
              <IndexBranchContextBar
                id={activeBranchConfig.id}
                label={activeBranchConfig.label}
                description={activeBranchConfig.description}
              />
            )}

            <IndexDirectoryContent
              totalPeopleCount={bundle.people.length}
              model={model}
              view={view}
              query={queryInput}
              onlyWithPhotos={onlyWithPhotos}
              hasActiveQuery={queryInput.trim().length > 0}
              hasActiveFilters={model.activeFilterCount > 0}
              shouldVirtualizeSections={model.filteredPeople.length > VIRTUALIZE_PEOPLE_THRESHOLD}
              expandedSectionIds={expandedSectionIds}
              livingExpanded={livingExpanded}
              placesById={placesById}
              personThumbMap={personThumbMap}
              baseUrl={baseUrl}
              canEdit={capabilities.canEdit}
              canManageSite={capabilities.canManageSite}
              onboarding={onboarding}
              onAddPerson={openCreate}
              onClearFilters={handleClearFilters}
              onExpandSection={(sectionId) => {
                setExpandedSectionIds((prev) => new Set([...prev, sectionId]));
              }}
              onSetLivingExpanded={setLivingExpanded}
            />

            <PluginSlot name="indexWidgets" />

            <IndexArchiveUtilityBar
              filteredCount={model.filteredPeople.length}
              publicCount={model.publicPeople.length}
              exportStatus={exportStatus}
              onExport={handleExportFilteredGedcom}
              supportsCalendarFeeds={Boolean(dataSource.getCalendarToken)}
              onOpenCalendar={() => {
                setCalendarOpen(true);
              }}
            />
          </>
        ) : (
          !loading && <PluginSlot name="indexWidgets" />
        )}
      </main>
      <IndexPageModals
        canEdit={capabilities.canEdit}
        createOpen={createOpen}
        calendarOpen={calendarOpen}
        signInOpen={signInOpen}
        inviteLabel={
          session?.principal_kind === 'invite_viewer' ? (session.inviteLabel ?? undefined) : undefined
        }
        onCloseCreate={() => {
          setCreateOpen(false);
        }}
        onCloseCalendar={() => {
          setCalendarOpen(false);
        }}
        onCloseSignIn={() => {
          setSignInOpen(false);
        }}
      />
      <KinloomFooter />
    </div>
  );
};
