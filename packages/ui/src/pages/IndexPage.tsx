import type { ArchiveBundle, KinloomSiteConfig, Place, SourceRecord } from '@kinloom/core';
import { buildPersonThumbMap } from '@kinloom/core';
import type React from 'react';
import {
  memo,
  Suspense,
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import atomStyles from '../components/Atoms.module.css';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { KinloomFooter } from '../components/KinloomFooter.js';
import { lazyImport } from '../components/lazyImport.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { ShellOnboardingDrawerContext, useOptionalOnboarding } from '../context/OnboardingContext.js';
import { cx, joinClasses } from '../lib/cx.js';
import { resolveCalendarFeedSupport } from '../lib/feedSupport.js';
import type { PeopleDirectoryModel, PeopleDirectoryView } from '../lib/peopleDirectoryModel.js';
import {
  buildDirectoryJumpTargetId,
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

const lazyNamed = <K extends string, P>(
  load: () => Promise<Record<K, React.ComponentType<P>>>,
  key: K
): React.LazyExoticComponent<React.ComponentType<P>> =>
  lazyImport(async () => ({ default: (await load())[key] }));

const LazyCreateEntityModal = lazyNamed(
  () => import('../components/wiki/CreateEntityModal.js'),
  'CreateEntityModal'
);
const LazyOnboardingChecklistDrawer = lazyNamed(
  () => import('../components/OnboardingChecklistDrawer.js'),
  'OnboardingChecklistDrawer'
);
const LazySubscribeCalendarModal = lazyNamed(
  () => import('../components/SubscribeCalendarModal.js'),
  'SubscribeCalendarModal'
);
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

const QUERY_URL_SYNC_DEBOUNCE_MS = 200;

const IndexBranchContextBar = memo<{
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
}>(function IndexBranchContextBar({ id, label, description }) {
  return (
    <div className={cx(indexStyles, 'index-branch-context')}>
      <span className={cx(indexStyles, 'index-branch-description')}>
        {description || `Showing the ${label} branch.`}
      </span>
      <Link to={`/tree?branch=${encodeURIComponent(id)}`} className={cx(atomStyles, 'ink-link-btn')}>
        View branch in Family Tree →
      </Link>
    </div>
  );
});

const IndexArchiveUtilityBar = memo<{
  readonly filteredCount: number;
  readonly publicCount: number;
  readonly livingCount: number;
  readonly exportStatus: string;
  readonly onExport: () => void;
  readonly onOpenCalendar?: (() => void) | undefined;
  readonly supportsCalendarFeeds?: boolean | undefined;
}>(function IndexArchiveUtilityBar({
  filteredCount,
  publicCount,
  livingCount,
  exportStatus,
  onExport,
  onOpenCalendar,
  supportsCalendarFeeds = false,
}) {
  const relativeLabel = `${filteredCount} matching ${filteredCount === 1 ? 'relative' : 'relatives'}`;
  const gedcomTitle =
    livingCount > 0
      ? `Download a GEDCOM 7.0 (.ged) file of ${relativeLabel} (includes ${livingCount} living, marked confidential; keep private)`
      : `Download a GEDCOM 7.0 (.ged) file of ${relativeLabel} (living relatives excluded)`;

  return (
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
            title={gedcomTitle}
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
});

const IndexPageModals = memo<{
  readonly canEdit: boolean;
  readonly createOpen: boolean;
  readonly calendarOpen: boolean;
  readonly onCloseCreate: () => void;
  readonly onCloseCalendar: () => void;
}>(function IndexPageModals({ canEdit, createOpen, calendarOpen, onCloseCreate, onCloseCalendar }) {
  return (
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
    </>
  );
});

function readDirectoryUrlParams(searchParams: URLSearchParams): {
  readonly urlQuery: string;
  readonly rawView: PeopleDirectoryView;
  readonly rawBranch: string;
  readonly onlyWithPhotos: boolean;
} {
  const rawPhotos = searchParams.get('photos');
  return {
    urlQuery: searchParams.get('q') ?? '',
    rawView: searchParams.get('view') === 'az' ? 'az' : 'generation',
    rawBranch: searchParams.get('branch') ?? 'all',
    onlyWithPhotos: rawPhotos === '1' || rawPhotos === 'true',
  };
}

function useDirectoryQuerySync(urlQuery: string, setSearchParams: ReturnType<typeof useSearchParams>[1]) {
  const [queryInput, setQueryInput] = useState<string>(urlQuery);
  const deferredQuery = useDeferredValue(queryInput);
  const [prevUrlQuery, setPrevUrlQuery] = useState<string>(urlQuery);
  if (urlQuery !== prevUrlQuery) {
    setPrevUrlQuery(urlQuery);
    if (queryInput.trim() !== urlQuery.trim()) {
      setQueryInput(urlQuery);
    }
  }

  const queryInputRef = useRef<string>(queryInput);
  const lastUrlQueryRef = useRef<string>(urlQuery);
  const querySyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelPendingQueryUrlSync = useCallback((): void => {
    if (querySyncTimerRef.current !== null) {
      clearTimeout(querySyncTimerRef.current);
      querySyncTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    queryInputRef.current = queryInput;
  }, [queryInput]);

  useEffect(() => {
    if (lastUrlQueryRef.current !== urlQuery) {
      lastUrlQueryRef.current = urlQuery;
      cancelPendingQueryUrlSync();
    }
  }, [urlQuery, cancelPendingQueryUrlSync]);

  useEffect(() => cancelPendingQueryUrlSync, [cancelPendingQueryUrlSync]);

  const flushQueryUrlSync = useCallback(
    (nextQuery: string): void => {
      cancelPendingQueryUrlSync();
      setSearchParams(
        (prev) => {
          const next = buildDirectoryUrlParams(prev, { query: nextQuery });
          return next.toString() === prev.toString() ? prev : next;
        },
        { replace: true }
      );
    },
    [cancelPendingQueryUrlSync, setSearchParams]
  );

  const updateDirectoryParams = useCallback(
    (patch: Parameters<typeof buildDirectoryUrlParams>[1], replace = false): void => {
      const hasPendingQuery = querySyncTimerRef.current !== null;
      cancelPendingQueryUrlSync();
      const mergedPatch =
        hasPendingQuery && patch.query === undefined ? { ...patch, query: queryInputRef.current } : patch;
      setSearchParams((prev) => buildDirectoryUrlParams(prev, mergedPatch), { replace });
    },
    [cancelPendingQueryUrlSync, setSearchParams]
  );

  const handleQueryChange = useCallback(
    (nextQuery: string): void => {
      queryInputRef.current = nextQuery;
      setQueryInput(nextQuery);
      cancelPendingQueryUrlSync();
      if (nextQuery.trim().length === 0) {
        flushQueryUrlSync('');
        return;
      }
      querySyncTimerRef.current = setTimeout(() => {
        querySyncTimerRef.current = null;
        flushQueryUrlSync(nextQuery);
      }, QUERY_URL_SYNC_DEBOUNCE_MS);
    },
    [cancelPendingQueryUrlSync, flushQueryUrlSync]
  );

  const handleQueryTrim = useCallback((): void => {
    const current = queryInputRef.current;
    const trimmed = current.trim();
    if (trimmed !== current) {
      queryInputRef.current = trimmed;
      setQueryInput(trimmed);
    }
    flushQueryUrlSync(trimmed);
  }, [flushQueryUrlSync]);

  const clearQueryInput = useCallback((): void => {
    cancelPendingQueryUrlSync();
    queryInputRef.current = '';
    setQueryInput('');
  }, [cancelPendingQueryUrlSync]);

  return {
    queryInput,
    deferredQuery,
    updateDirectoryParams,
    handleQueryChange,
    handleQueryTrim,
    clearQueryInput,
  };
}

const EMPTY_THUMB_MAP: ReadonlyMap<string, string> = new Map();
const LIVING_GROUP_ID = buildDirectoryJumpTargetId('living');

function useDirectoryAccordionState(params: {
  readonly view: PeopleDirectoryView;
  readonly hasActiveQuery: boolean;
  readonly visibleGroupIds: readonly string[];
}) {
  const { view, hasActiveQuery, visibleGroupIds } = params;
  const [openGroupIds, setOpenGroupIds] = useState<ReadonlySet<string>>(() => new Set());
  const [closedWhileSearchingIds, setClosedWhileSearchingIds] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [printExpanded, setPrintExpanded] = useState<boolean>(false);
  const [prevResetKey, setPrevResetKey] = useState<{
    readonly view: PeopleDirectoryView;
    readonly hasActiveQuery: boolean;
  }>({ view, hasActiveQuery });

  if (prevResetKey.view !== view || prevResetKey.hasActiveQuery !== hasActiveQuery) {
    const wasSearching = prevResetKey.hasActiveQuery;
    const viewChanged = prevResetKey.view !== view;
    setPrevResetKey({ view, hasActiveQuery });
    if (viewChanged || (wasSearching && !hasActiveQuery)) {
      setOpenGroupIds(new Set());
      setClosedWhileSearchingIds(new Set());
    } else if (!wasSearching && hasActiveQuery) {
      setClosedWhileSearchingIds(new Set());
    }
  }

  // Expand collapsed groups before printing and restore prior open state afterwards.
  useEffect(() => {
    const handleBeforePrint = (): void => {
      setPrintExpanded(true);
    };
    const handleAfterPrint = (): void => {
      setPrintExpanded(false);
    };
    window.addEventListener('beforeprint', handleBeforePrint);
    window.addEventListener('afterprint', handleAfterPrint);
    return () => {
      window.removeEventListener('beforeprint', handleBeforePrint);
      window.removeEventListener('afterprint', handleAfterPrint);
    };
  }, []);

  const isGroupOpen = useCallback(
    (groupId: string): boolean => {
      if (printExpanded) {
        return true;
      }
      if (hasActiveQuery) {
        return !closedWhileSearchingIds.has(groupId);
      }
      return openGroupIds.has(groupId);
    },
    [printExpanded, hasActiveQuery, closedWhileSearchingIds, openGroupIds]
  );

  const allExpanded = visibleGroupIds.length > 0 && visibleGroupIds.every(isGroupOpen);
  const hasAnyOpenGroup = visibleGroupIds.some(isGroupOpen);
  const hasAnyOpenSection = visibleGroupIds.some(
    (groupId) => groupId !== LIVING_GROUP_ID && isGroupOpen(groupId)
  );

  const handleGroupToggle = useCallback(
    (groupId: string, nextOpen: boolean): void => {
      if (printExpanded) {
        return;
      }
      if (hasActiveQuery) {
        setClosedWhileSearchingIds((prev) => {
          const currentlyClosed = prev.has(groupId);
          if (nextOpen ? !currentlyClosed : currentlyClosed) {
            return prev;
          }
          const next = new Set(prev);
          if (nextOpen) {
            next.delete(groupId);
          } else {
            next.add(groupId);
          }
          return next;
        });
        return;
      }
      setOpenGroupIds((prev) => {
        if (prev.has(groupId) === nextOpen) {
          return prev;
        }
        const next = new Set(prev);
        if (nextOpen) {
          next.add(groupId);
        } else {
          next.delete(groupId);
        }
        return next;
      });
    },
    [printExpanded, hasActiveQuery]
  );

  const handleOpenGroup = useCallback(
    (groupId: string): void => {
      handleGroupToggle(groupId, true);
    },
    [handleGroupToggle]
  );

  const handleToggleAll = useCallback((): void => {
    const nextOpen = !allExpanded;
    if (hasActiveQuery) {
      setClosedWhileSearchingIds(nextOpen ? new Set() : new Set(visibleGroupIds));
      return;
    }
    setOpenGroupIds(nextOpen ? new Set(visibleGroupIds) : new Set());
  }, [allExpanded, hasActiveQuery, visibleGroupIds]);

  return {
    allExpanded,
    hasAnyOpenGroup,
    hasAnyOpenSection,
    isGroupOpen,
    handleGroupToggle,
    handleOpenGroup,
    handleToggleAll,
  };
}

function useIndexGedcomExport(params: {
  readonly bundle: ArchiveBundle | null;
  readonly model: PeopleDirectoryModel;
  readonly siteConfig: KinloomSiteConfig;
  readonly placesById: Map<string, Place>;
  readonly sourcesById: Map<string, SourceRecord>;
  readonly branch: string;
  readonly activeBranchLabel: string | null;
  readonly onlyWithPhotos: boolean;
  readonly query: string;
  readonly view: PeopleDirectoryView;
}) {
  const {
    bundle,
    model,
    siteConfig,
    placesById,
    sourcesById,
    branch,
    activeBranchLabel,
    onlyWithPhotos,
    query,
    view,
  } = params;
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

  const handleExportFilteredGedcom = useCallback((): void => {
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
    updateExportStatus('Preparing GEDCOM export…');
    void trackedImport(() => import('./index/indexExportHelpers.js'))
      .then(({ exportFilteredGedcom }) =>
        exportFilteredGedcom({
          bundle,
          model,
          siteConfig,
          placesById,
          sourcesById,
          branch,
          activeBranchLabel,
          onlyWithPhotos,
          query,
          view,
          onStatus: updateExportStatus,
        })
      )
      .catch(() => {
        updateExportStatus('Unable to export GEDCOM right now. Try again.');
      });
  }, [
    activeBranchLabel,
    branch,
    bundle,
    model,
    onlyWithPhotos,
    placesById,
    query,
    siteConfig,
    sourcesById,
    view,
  ]);

  return { exportStatus, handleExportFilteredGedcom };
}

export const IndexPage: React.FC = () => {
  const {
    siteConfig,
    baseUrl,
    bundle,
    placesById,
    sourcesById,
    capabilities,
    dataSource,
    loading,
    error,
    reloadArchive,
  } = useArchiveData();
  const onboarding = useOptionalOnboarding();
  const hasShellDrawer = useContext(ShellOnboardingDrawerContext);
  const [searchParams, setSearchParams] = useSearchParams();
  const { urlQuery, rawView, rawBranch, onlyWithPhotos } = readDirectoryUrlParams(searchParams);
  const {
    queryInput,
    deferredQuery,
    updateDirectoryParams,
    handleQueryChange,
    handleQueryTrim,
    clearQueryInput,
  } = useDirectoryQuerySync(urlQuery, setSearchParams);

  const [createOpen, setCreateOpen] = useState<boolean>(false);
  const [calendarOpen, setCalendarOpen] = useState<boolean>(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState<boolean>(false);
  const [expandedSectionIds, setExpandedSectionIds] = useState<ReadonlySet<string>>(() => new Set());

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
        filter: { view: rawView, branch: rawBranch, onlyWithPhotos, query: deferredQuery },
      }),
    [bundle, siteConfig, placesById, archiveBase, rawView, rawBranch, onlyWithPhotos, deferredQuery]
  );
  const { view, branch } = useMemo(
    () => parseDirectoryFilterUrlParams(searchParams, model.populatedBranches),
    [searchParams, model.populatedBranches]
  );
  const hasActiveQuery = deferredQuery.trim().length > 0;
  const visibleGroupIds = useMemo(() => {
    const ids: string[] = [];
    if (view === 'generation' && model.livingPeople.length > 0) {
      ids.push(LIVING_GROUP_ID);
    }
    for (const sec of model.sections) {
      ids.push(buildDirectoryJumpTargetId(sec.id));
    }
    return ids;
  }, [view, model.livingPeople.length, model.sections]);
  const {
    allExpanded,
    hasAnyOpenGroup,
    hasAnyOpenSection,
    isGroupOpen,
    handleGroupToggle,
    handleOpenGroup,
    handleToggleAll,
  } = useDirectoryAccordionState({ view, hasActiveQuery, visibleGroupIds });
  const [hasEverOpenedGroup, setHasEverOpenedGroup] = useState<boolean>(hasAnyOpenGroup);
  if (hasAnyOpenGroup && !hasEverOpenedGroup) {
    setHasEverOpenedGroup(true);
  }
  const personThumbMap = useMemo(
    () => (bundle && hasEverOpenedGroup ? buildPersonThumbMap(bundle) : EMPTY_THUMB_MAP),
    [bundle, hasEverOpenedGroup]
  );
  const activeBranchConfig = useMemo(
    () => (branch !== 'all' ? model.populatedBranches.find((b) => b.id === branch) : undefined),
    [branch, model.populatedBranches]
  );
  const hasVisibleDirectoryGroups = visibleGroupIds.length > 0;
  const { exportStatus, handleExportFilteredGedcom } = useIndexGedcomExport({
    bundle,
    model,
    siteConfig,
    placesById,
    sourcesById,
    branch,
    activeBranchLabel: activeBranchConfig?.label ?? null,
    onlyWithPhotos,
    query: deferredQuery,
    view,
  });

  const resetExpanded = useCallback((): void => {
    setExpandedSectionIds(new Set());
  }, []);

  const handleViewChange = useCallback(
    (nextView: PeopleDirectoryView): void => {
      setMobileFiltersOpen(false);
      if (nextView === view) {
        return;
      }
      resetExpanded();
      updateDirectoryParams({ view: nextView });
    },
    [resetExpanded, updateDirectoryParams, view]
  );

  const handleBranchChange = useCallback(
    (nextBranch: string): void => {
      if (nextBranch === branch) {
        return;
      }
      resetExpanded();
      updateDirectoryParams({ branch: nextBranch });
    },
    [branch, resetExpanded, updateDirectoryParams]
  );

  const handleTogglePhotos = useCallback((): void => {
    resetExpanded();
    updateDirectoryParams({ onlyWithPhotos: !onlyWithPhotos });
  }, [onlyWithPhotos, resetExpanded, updateDirectoryParams]);

  const handleClearFilters = useCallback((): void => {
    clearQueryInput();
    resetExpanded();
    setMobileFiltersOpen(false);
    updateDirectoryParams({ branch: 'all', query: '', onlyWithPhotos: false });
  }, [clearQueryInput, resetExpanded, updateDirectoryParams]);

  const openCreate = useCallback((): void => {
    setCreateOpen(true);
  }, []);

  const closeCreate = useCallback((): void => {
    setCreateOpen(false);
  }, []);

  const openCalendar = useCallback((): void => {
    setCalendarOpen(true);
  }, []);

  const closeCalendar = useCallback((): void => {
    setCalendarOpen(false);
  }, []);

  const handleExpandSection = useCallback((sectionId: string): void => {
    setExpandedSectionIds((prev) => new Set([...prev, sectionId]));
  }, []);

  const supportsCalendarFeeds = useMemo(
    () => resolveCalendarFeedSupport(dataSource, siteConfig.site.canonicalUrl).supportsCalendarFeeds,
    [dataSource, siteConfig.site.canonicalUrl]
  );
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
              showToggleAll={hasVisibleDirectoryGroups}
              allExpanded={allExpanded}
              onToggleAll={handleToggleAll}
              onSetMobileFiltersOpen={setMobileFiltersOpen}
              onViewChange={handleViewChange}
              onBranchChange={handleBranchChange}
              onQueryChange={handleQueryChange}
              onQueryTrim={handleQueryTrim}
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
              query={deferredQuery}
              onlyWithPhotos={onlyWithPhotos}
              hasActiveQuery={hasActiveQuery}
              hasActiveFilters={model.activeFilterCount > 0}
              expandedSectionIds={expandedSectionIds}
              isGroupOpen={isGroupOpen}
              hasAnyOpenSection={hasAnyOpenSection}
              placesById={placesById}
              personThumbMap={personThumbMap}
              baseUrl={baseUrl}
              canEdit={capabilities.canEdit}
              canManageSite={capabilities.canManageSite}
              onboarding={onboarding}
              onToggleGroup={handleGroupToggle}
              onOpenGroup={handleOpenGroup}
              onAddPerson={openCreate}
              onClearFilters={handleClearFilters}
              onExpandSection={handleExpandSection}
            />

            <PluginSlot name="indexWidgets" />

            {model.publicPeople.length > 0 && (
              <IndexArchiveUtilityBar
                filteredCount={model.filteredPeople.length}
                publicCount={model.publicPeople.length}
                livingCount={model.filteredPeople.filter((p) => p.is_living).length}
                exportStatus={exportStatus}
                onExport={handleExportFilteredGedcom}
                supportsCalendarFeeds={supportsCalendarFeeds}
                onOpenCalendar={openCalendar}
              />
            )}
          </>
        ) : (
          !loading && <PluginSlot name="indexWidgets" />
        )}
      </main>
      <IndexPageModals
        canEdit={capabilities.canEdit}
        createOpen={createOpen}
        calendarOpen={calendarOpen}
        onCloseCreate={closeCreate}
        onCloseCalendar={closeCalendar}
      />
      {!hasShellDrawer && onboarding?.state.checklist_visibility === 'open' && (
        <Suspense fallback={null}>
          <LazyOnboardingChecklistDrawer />
        </Suspense>
      )}
      <KinloomFooter />
    </div>
  );
};
