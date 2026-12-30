import { buildPersonThumbMap } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { EmptyStateNotice } from '../components/Atoms.js';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { KinloomFooter } from '../components/KinloomFooter.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useIsMobileViewport } from '../hooks/useIsMobileViewport.js';
import { cx, joinClasses } from '../lib/cx.js';
import { formatReaderLoadError, KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import controlStyles from '../styles/Controls.module.css';
import layoutStyles from '../styles/Layout.module.css';
import kinshipStyles from './KinshipPage.module.css';
import { KinshipResultSection } from './kinship/KinshipResultSection.js';
import { KinshipExamplesBar, KinshipSelectorCard } from './kinship/KinshipSelectorCard.js';
import {
  computeKinshipFilterOptions,
  computeKinshipPairSelection,
  computeKinshipPathPresentation,
  computeSelectableKinshipPeople,
} from './kinship/kinshipPageHelpers.js';

const KINSHIP_FILTER_PANEL_ID = 'kinship-relative-filter';

const KinshipLoadingSkeleton: React.FC = () => (
  <div className={cx(layoutStyles, 'page-shell')}>
    <ExplorerTopBar />
    <main id="main-content" className={cx(layoutStyles, 'index-page')}>
      <div
        className={cx(kinshipStyles, 'kinship-loading-skeleton')}
        role="status"
        aria-label="Loading kinship archive"
      >
        <span className={cx(kinshipStyles, 'visually-hidden')}>Loading kinship archive…</span>
        <div className={cx(kinshipStyles, 'kinship-skeleton-line kinship-skeleton-line-lg')} />
        <div className={cx(kinshipStyles, 'kinship-skeleton-card')} />
        <div className={cx(kinshipStyles, 'kinship-skeleton-card kinship-skeleton-card-tall')} />
      </div>
    </main>
  </div>
);

function useKinshipFilterControls(params: {
  readonly isMobile: boolean;
  readonly canFilter: boolean;
  readonly normalizedFilter: string;
  readonly setPersonFilter: React.Dispatch<React.SetStateAction<string>>;
  readonly filterInputRef: React.RefObject<HTMLInputElement | null>;
}) {
  const { isMobile, canFilter, normalizedFilter, setPersonFilter, filterInputRef } = params;
  const [filterOpen, setFilterOpen] = useState<boolean>(false);
  const [mobileSelectorOpen, setMobileSelectorOpen] = useState<boolean>(false);

  const isMobileSelectorExpanded = mobileSelectorOpen || filterOpen || Boolean(normalizedFilter);
  const isFilterExpanded =
    canFilter && (isMobile ? isMobileSelectorExpanded : filterOpen || Boolean(normalizedFilter));

  useEffect(() => {
    if (filterOpen) {
      filterInputRef.current?.focus();
    }
  }, [filterOpen, filterInputRef]);

  const handleToggleFilter = useCallback(() => {
    if (normalizedFilter) {
      setFilterOpen(true);
      if (isMobile) {
        setMobileSelectorOpen(true);
      }
      filterInputRef.current?.focus();
      return;
    }
    if (isMobile) {
      const next = !isMobileSelectorExpanded;
      setFilterOpen(next);
      setMobileSelectorOpen(next);
      return;
    }
    setFilterOpen((prev) => !prev);
  }, [filterInputRef, isMobile, isMobileSelectorExpanded, normalizedFilter]);

  const handleToggleMobileSelector = useCallback(() => {
    if (isMobileSelectorExpanded) {
      setMobileSelectorOpen(false);
      setFilterOpen(false);
      if (normalizedFilter) {
        setPersonFilter('');
      }
      return;
    }
    setMobileSelectorOpen(true);
  }, [isMobileSelectorExpanded, normalizedFilter, setPersonFilter]);

  const handlePersonFilterChange = useCallback(
    (next: string) => {
      setPersonFilter(next);
      if (isMobile && next.trim()) {
        setMobileSelectorOpen(true);
      }
    },
    [isMobile, setPersonFilter]
  );

  return {
    isMobileSelectorExpanded,
    isFilterExpanded,
    handleToggleFilter,
    handleToggleMobileSelector,
    handlePersonFilterChange,
  };
}

function readKinshipPairQueryParams(searchParams: URLSearchParams): {
  readonly fromParam: string | null;
  readonly toParam: string | null;
} {
  return {
    fromParam: searchParams.get('from') ?? searchParams.get('a'),
    toParam: searchParams.get('to') ?? searchParams.get('b'),
  };
}

export const KinshipPage: React.FC = () => {
  const {
    siteConfig,
    baseUrl,
    bundle,
    peopleById,
    peopleBySlug,
    placesById,
    capabilities,
    loading,
    error,
    reloadArchive,
  } = useArchiveData();
  const [searchParams, setSearchParams] = useSearchParams();
  const [personFilter, setPersonFilter] = useState<string>('');
  const isMobile = useIsMobileViewport();
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const resultSectionRef = useRef<HTMLElement | null>(null);

  const personThumbMap = useMemo(
    () => (bundle ? buildPersonThumbMap(bundle) : new Map<string, string>()),
    [bundle]
  );

  const { fromParam, toParam } = readKinshipPairQueryParams(searchParams);

  const selectablePeople = useMemo(() => computeSelectableKinshipPeople(bundle?.people), [bundle?.people]);

  const { effectiveFromId, effectiveToId, personA, personB, visiblePresets, visiblePresetsKey } = useMemo(
    () =>
      computeKinshipPairSelection({
        featuredPairs: siteConfig.featuredKinshipPairs,
        fromParam,
        toParam,
        selectablePeople,
        peopleById,
        peopleBySlug,
        loading,
        bundle,
      }),
    [
      siteConfig.featuredKinshipPairs,
      fromParam,
      toParam,
      selectablePeople,
      peopleById,
      peopleBySlug,
      loading,
      bundle,
    ]
  );

  const { result, multiPathResult, alternativePaths, presentation, topology, sparkline, treePathUrl } =
    useMemo(
      () =>
        computeKinshipPathPresentation({
          bundle,
          effectiveFromId,
          effectiveToId,
          personA,
          personB,
          peopleById,
          placesById,
        }),
      [bundle, effectiveFromId, effectiveToId, personA, personB, peopleById, placesById]
    );

  const { normalizedFilter, filteredPeople, fromOptions, toOptions } = useMemo(
    () =>
      computeKinshipFilterOptions({
        selectablePeople,
        personFilter,
        personA,
        personB,
      }),
    [selectablePeople, personFilter, personA, personB]
  );

  const canFilter = selectablePeople.length > 12;
  const {
    isMobileSelectorExpanded,
    isFilterExpanded,
    handleToggleFilter,
    handleToggleMobileSelector,
    handlePersonFilterChange,
  } = useKinshipFilterControls({
    isMobile,
    canFilter,
    normalizedFilter,
    setPersonFilter,
    filterInputRef,
  });

  const syncPairToUrl = useCallback(
    (nextFromId: string, nextToId: string) => {
      const fromSlug = peopleById.get(nextFromId)?.slug || nextFromId;
      const toSlug = peopleById.get(nextToId)?.slug || nextToId;
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set('from', fromSlug);
          next.set('to', toSlug);
          return next;
        },
        { replace: false }
      );
    },
    [peopleById, setSearchParams]
  );

  useEffect(() => {
    if (loading || !bundle || selectablePeople.length < 2 || !effectiveFromId || !effectiveToId) {
      return;
    }
    if (fromParam && toParam) {
      return;
    }
    const fromSlug = peopleById.get(effectiveFromId)?.slug || effectiveFromId;
    const toSlug = peopleById.get(effectiveToId)?.slug || effectiveToId;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('from', fromSlug);
        next.set('to', toSlug);
        return next;
      },
      { replace: true }
    );
  }, [
    loading,
    bundle,
    selectablePeople.length,
    effectiveFromId,
    effectiveToId,
    fromParam,
    toParam,
    peopleById,
    setSearchParams,
  ]);

  if (error && !bundle) {
    return (
      <div className={cx(layoutStyles, 'page-shell')}>
        <ExplorerTopBar />
        <main id="main-content" className={cx(layoutStyles, 'index-page')}>
          <EmptyStateNotice
            title="Unable to load kinship archive"
            body={formatReaderLoadError(error, 'Unable to load archive records right now.')}
            action={
              <button
                type="button"
                className={joinClasses(
                  cx(controlStyles, 'pill-btn'),
                  cx(kinshipStyles, 'kinship-empty-action-btn')
                )}
                onClick={reloadArchive}
              >
                Try again
              </button>
            }
          />
        </main>
        <KinloomFooter />
      </div>
    );
  }

  if (loading || !bundle) {
    return <KinshipLoadingSkeleton />;
  }

  return (
    <div className={cx(layoutStyles, 'page-shell')}>
      <ExplorerTopBar />
      <main
        id="main-content"
        className={joinClasses(cx(layoutStyles, 'place-page'), cx(kinshipStyles, 'kinship-page'))}
      >
        <section
          className={joinClasses(cx(layoutStyles, 'wire-banner'), cx(kinshipStyles, 'kinship-banner'))}
        >
          <div className={cx(kinshipStyles, 'kinship-banner-copy')}>
            <h1>{KINLOOM_VOCABULARY.kinship.heading}</h1>
            <p>{KINLOOM_VOCABULARY.kinship.lead}</p>
          </div>
          {canFilter && (
            <button
              type="button"
              className={joinClasses(
                cx(controlStyles, 'pill-btn'),
                cx(
                  kinshipStyles,
                  `kinship-filter-toggle-btn print-hide${isFilterExpanded ? ' is-open' : ''}${normalizedFilter ? ' is-active' : ''}`
                )
              )}
              aria-expanded={isFilterExpanded}
              aria-controls={KINSHIP_FILTER_PANEL_ID}
              onClick={handleToggleFilter}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
                <path
                  d="M2.5 4h11M4.5 8h7M6.5 12h3"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
              </svg>
              <span>Filter</span>
            </button>
          )}
        </section>

        {selectablePeople.length < 2 ? (
          <EmptyStateNotice
            title="At least two people are needed to compare kinship."
            body={
              capabilities.canEdit
                ? 'Add more family records to trace relationships, lifespan overlap, and shared places.'
                : 'This archive needs at least two visible people to trace relationships, lifespan overlap, and shared places.'
            }
            action={
              <Link
                to="/"
                className={joinClasses(
                  cx(controlStyles, 'pill-btn'),
                  cx(kinshipStyles, 'kinship-empty-action-btn')
                )}
              >
                Return to People
              </Link>
            }
          />
        ) : (
          <>
            <KinshipSelectorCard
              selectableCount={selectablePeople.length}
              filterExpanded={isFilterExpanded}
              filterPanelId={KINSHIP_FILTER_PANEL_ID}
              filterInputRef={filterInputRef}
              personFilter={personFilter}
              normalizedFilter={normalizedFilter}
              filteredCount={filteredPeople.length}
              effectiveFromId={effectiveFromId}
              effectiveToId={effectiveToId}
              personA={personA}
              personB={personB}
              fromOptions={fromOptions}
              toOptions={toOptions}
              isMobile={isMobile}
              mobileSelectorExpanded={isMobileSelectorExpanded}
              onToggleMobileSelector={handleToggleMobileSelector}
              onPersonFilterChange={handlePersonFilterChange}
              onSyncPair={syncPairToUrl}
            />

            <div className={cx(kinshipStyles, 'kinship-results-flow')}>
              <KinshipExamplesBar
                visiblePresets={visiblePresets}
                visiblePresetsKey={visiblePresetsKey}
                effectiveFromId={effectiveFromId}
                effectiveToId={effectiveToId}
                resultSectionRef={resultSectionRef}
                onSelectPreset={syncPairToUrl}
              />

              {result && personA && personB && presentation && (
                <KinshipResultSection
                  resultSectionRef={resultSectionRef}
                  effectiveFromId={effectiveFromId}
                  effectiveToId={effectiveToId}
                  personA={personA}
                  personB={personB}
                  result={result}
                  multiPathResult={multiPathResult}
                  alternativePaths={alternativePaths}
                  presentation={presentation}
                  topology={topology}
                  sparkline={sparkline}
                  treePathUrl={treePathUrl}
                  peopleById={peopleById}
                  personThumbMap={personThumbMap}
                  baseUrl={baseUrl}
                />
              )}
            </div>
          </>
        )}
      </main>
      <KinloomFooter />
    </div>
  );
};
