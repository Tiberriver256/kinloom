import type { ArchiveEvent } from '@kinloom/core';
import {
  buildPersonThumbMap,
  computeTimeSnapshot,
  DEFAULT_MIGRATION_ERAS,
  getSuggestedSnapshotYears,
  pickDefaultSnapshotYear,
  TIME_MAX_YEAR,
  TIME_MIN_YEAR,
} from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import atomStyles from '../components/Atoms.module.css';
import { EvidenceLegendPanel, EvidenceLegendTrigger } from '../components/EvidenceLegend.js';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { KinloomFooter } from '../components/KinloomFooter.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useOptionalOnboarding } from '../context/OnboardingContext.js';
import { useDocumentTitle } from '../hooks/useDocumentTitle.js';
import { cx, joinClasses } from '../lib/cx.js';
import {
  buildRidgelineGeometry,
  buildTimeSearchParams,
  computeArchiveYearDensity,
  filterTimeSnapshotByCategory,
  formatCountWithUnit,
  parseTimeSearchParams,
  type TimeCategoryFilter,
} from '../lib/timeFormatting.js';
import { formatReaderLoadError, KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import controlStyles from '../styles/Controls.module.css';
import timeStyles from './TimePage.module.css';
import { TimeScrubberControls } from './time/TimeScrubberControls.js';
import { TimeSnapshotBody } from './time/TimeSnapshotBody.js';
import { computeAvailableErasInYear, findAdjacentAnchorYears } from './time/timePageDomHelpers.js';

interface TimePageHeaderProps {
  readonly activeYear: number;
  readonly hasSnapshot: boolean;
  readonly locatedCount: number;
  readonly townCount: number;
}

const TimePageHeader: React.FC<TimePageHeaderProps> = ({
  activeYear,
  hasSnapshot,
  locatedCount,
  townCount,
}) => {
  const [legendOpen, setLegendOpen] = useState(false);
  const legendPanelId = useId();

  return (
    <>
      <header
        className={joinClasses(
          cx(atomStyles, 'folio-header axis-page-header'),
          cx(timeStyles, 'time-folio-header')
        )}
      >
        <div className={cx(timeStyles, 'time-header-top')}>
          <div className={'time-header-copy'}>
            <h1 className={cx(atomStyles, 'folio-title')}>
              {KINLOOM_VOCABULARY.time.heading}{' '}
              <span className={cx(timeStyles, 'handwritten-year-hero')} aria-live="polite">
                {activeYear}
              </span>
            </h1>
            <p className={cx(atomStyles, 'folio-lead')}>{KINLOOM_VOCABULARY.time.lead}</p>
          </div>
          <div className={cx(timeStyles, 'time-header-meta')}>
            <div className={cx(timeStyles, 'time-header-summary')}>
              {hasSnapshot && (
                <>
                  <span aria-live="polite">
                    {locatedCount}
                    {'\u00A0'}located · {formatCountWithUnit(townCount, 'town')}
                  </span>
                  <span className={cx(timeStyles, 'time-header-sep')} aria-hidden="true">
                    {' '}
                    ·{' '}
                  </span>
                </>
              )}
              <EvidenceLegendTrigger
                open={legendOpen}
                panelId={legendPanelId}
                inline
                onToggle={() => {
                  setLegendOpen((prev) => !prev);
                }}
              />
            </div>
          </div>
        </div>
      </header>

      {legendOpen && (
        <EvidenceLegendPanel
          panelId={legendPanelId}
          showRegistryLink
          className={cx(timeStyles, 'time-legend-panel')}
        />
      )}
    </>
  );
};

const TIME_SCRUB_URL_COMMIT_MS = 160;

export const TimePage: React.FC = () => {
  const { siteConfig, baseUrl, bundle, placesById, capabilities, loading, error, reloadArchive } =
    useArchiveData();
  const onboarding = useOptionalOnboarding();
  const [searchParams, setSearchParams] = useSearchParams();
  const [scrubState, setScrubState] = useState<{
    readonly baseUrlYear: number | null;
    readonly year: number;
  } | null>(null);
  const pendingScrubTimerRef = useRef<number | null>(null);
  const pendingScrubYearRef = useRef<number | null>(null);

  const migrationEras = useMemo(
    () => (siteConfig.migrationEras.length > 0 ? siteConfig.migrationEras : DEFAULT_MIGRATION_ERAS),
    [siteConfig.migrationEras]
  );

  const validEraIds = useMemo(() => new Set(migrationEras.map((era) => era.id)), [migrationEras]);

  const {
    year: urlYear,
    category,
    era,
  } = useMemo(() => parseTimeSearchParams(searchParams, validEraIds), [searchParams, validEraIds]);

  const defaultYear = useMemo(
    () => (bundle ? pickDefaultSnapshotYear(bundle, placesById, siteConfig.anchorYears) : null),
    [bundle, placesById, siteConfig.anchorYears]
  );

  const suggestedYears = useMemo(
    () => (bundle ? getSuggestedSnapshotYears(bundle, placesById, siteConfig.anchorYears) : []),
    [bundle, placesById, siteConfig.anchorYears]
  );

  const committedYear = urlYear ?? defaultYear ?? suggestedYears[0]?.year ?? 1860;
  const effectiveScrubYear =
    scrubState !== null && scrubState.baseUrlYear === urlYear ? scrubState.year : null;
  const activeYear = effectiveScrubYear ?? committedYear;

  useDocumentTitle(`${KINLOOM_VOCABULARY.time.heading} ${committedYear}`, {
    siteTitle: siteConfig.site.title,
  });

  const clearPendingScrubCommit = useCallback(() => {
    if (pendingScrubTimerRef.current !== null) {
      window.clearTimeout(pendingScrubTimerRef.current);
      pendingScrubTimerRef.current = null;
    }
    pendingScrubYearRef.current = null;
  }, []);

  useEffect(() => clearPendingScrubCommit, [clearPendingScrubCommit]);

  const latestQueryRef = useRef({ urlYear, activeYear, category, era });
  latestQueryRef.current = { urlYear, activeYear, category, era };

  useEffect(() => {
    if (!bundle || urlYear !== null) {
      return;
    }
    setSearchParams(buildTimeSearchParams({ year: activeYear, category, era }), { replace: true });
  }, [bundle, urlYear, activeYear, category, era, setSearchParams]);

  const commitTimeQuery = useCallback(
    (patch: Partial<{ year: number; category: TimeCategoryFilter; era: string }>, replace = false) => {
      clearPendingScrubCommit();
      setScrubState(null);
      const current = latestQueryRef.current;
      setSearchParams(
        buildTimeSearchParams({
          year: patch.year ?? current.activeYear,
          category: patch.category ?? current.category,
          era: patch.era ?? current.era,
        }),
        { replace }
      );
    },
    [clearPendingScrubCommit, setSearchParams]
  );

  const flushScrubYear = useCallback(() => {
    if (pendingScrubTimerRef.current !== null) {
      window.clearTimeout(pendingScrubTimerRef.current);
      pendingScrubTimerRef.current = null;
    }
    const targetYear = pendingScrubYearRef.current;
    pendingScrubYearRef.current = null;
    if (targetYear === null) {
      return;
    }
    const current = latestQueryRef.current;
    if (targetYear === current.urlYear) {
      setScrubState(null);
      return;
    }
    setSearchParams(
      buildTimeSearchParams({
        year: targetYear,
        category: current.category,
        era: current.era,
      }),
      { replace: true }
    );
  }, [setSearchParams]);

  const selectYear = useCallback(
    (nextYear: number, replace = false) => {
      if (!replace) {
        commitTimeQuery({ year: nextYear }, false);
        return;
      }
      const baseUrlYear = latestQueryRef.current.urlYear;
      setScrubState({ baseUrlYear, year: nextYear });
      pendingScrubYearRef.current = nextYear;
      if (pendingScrubTimerRef.current !== null) {
        window.clearTimeout(pendingScrubTimerRef.current);
      }
      pendingScrubTimerRef.current = window.setTimeout(() => {
        flushScrubYear();
      }, TIME_SCRUB_URL_COMMIT_MS);
    },
    [commitTimeQuery, flushScrubYear]
  );

  const recordInteract = useCallback(() => {
    onboarding?.recordSignal('map_or_time_interact');
  }, [onboarding]);

  const handleCommitQuery = useCallback(
    (patch: Partial<{ category: TimeCategoryFilter; era: string }>) => {
      commitTimeQuery(patch, false);
    },
    [commitTimeQuery]
  );

  const handleResetFilters = useCallback(() => {
    commitTimeQuery({ category: 'all', era: 'all' }, false);
  }, [commitTimeQuery]);

  const handleSelectYearWithSignal = useCallback(
    (year: number) => {
      selectYear(year, false);
      recordInteract();
    },
    [selectYear, recordInteract]
  );

  const rawSnapshot = useMemo(
    () => (bundle ? computeTimeSnapshot(bundle, activeYear, placesById) : null),
    [bundle, activeYear, placesById]
  );

  const eventsById = useMemo(
    () => (bundle ? new Map(bundle.events.map((ev) => [ev.id, ev])) : new Map<string, ArchiveEvent>()),
    [bundle]
  );

  const snapshot = useMemo(
    () =>
      rawSnapshot
        ? filterTimeSnapshotByCategory({
            snapshot: rawSnapshot,
            category,
            era,
            eventsById,
            placesById,
            migrationEras,
          })
        : null,
    [rawSnapshot, category, era, eventsById, placesById, migrationEras]
  );

  const availableErasInYear = useMemo(
    () => computeAvailableErasInYear(rawSnapshot, migrationEras, era),
    [rawSnapshot, migrationEras, era]
  );

  const yearDensity = useMemo(
    () => (bundle ? computeArchiveYearDensity(bundle, TIME_MIN_YEAR, TIME_MAX_YEAR) : []),
    [bundle]
  );

  const ridgeline = useMemo(
    () => buildRidgelineGeometry(yearDensity, activeYear, 400, 28),
    [yearDensity, activeYear]
  );

  const personThumbMap = useMemo(
    () => (bundle ? buildPersonThumbMap(bundle) : new Map<string, string>()),
    [bundle]
  );

  const { prevAnchorYear, nextAnchorYear } = useMemo(
    () => findAdjacentAnchorYears(suggestedYears, activeYear),
    [suggestedYears, activeYear]
  );

  const locatedCount = useMemo(
    () => (snapshot ? snapshot.lanes.reduce((sum, lane) => sum + lane.people.length, 0) : 0),
    [snapshot]
  );

  const townCount = snapshot ? snapshot.lanes.length : 0;
  const fallbackAnchors = useMemo(() => {
    if (!snapshot || snapshot.lanes.length > 0 || suggestedYears.length === 0) {
      return { a: undefined, b: undefined };
    }
    const sorted = [...suggestedYears].sort(
      (a, b) => Math.abs(a.year - activeYear) - Math.abs(b.year - activeYear)
    );
    return { a: sorted[0]?.year, b: sorted[1]?.year };
  }, [snapshot, suggestedYears, activeYear]);
  const hasTimelineFilters = category !== 'all' || era !== 'all';

  return (
    <div>
      <ExplorerTopBar />
      <main id="main-content" className={cx(timeStyles, 'time-page')}>
        <TimePageHeader
          activeYear={activeYear}
          hasSnapshot={Boolean(snapshot)}
          locatedCount={locatedCount}
          townCount={townCount}
        />

        <TimeScrubberControls
          activeYear={activeYear}
          familyName={siteConfig.site.familyName}
          suggestedYears={suggestedYears}
          prevAnchorYear={prevAnchorYear}
          nextAnchorYear={nextAnchorYear}
          ridgeline={ridgeline}
          category={category}
          era={era}
          hasTimelineFilters={hasTimelineFilters}
          showFilterRow={Boolean(rawSnapshot && (rawSnapshot.lanes.length > 0 || hasTimelineFilters))}
          availableErasInYear={availableErasInYear}
          onSelectYear={selectYear}
          onCommitScrub={flushScrubYear}
          onCommitQuery={handleCommitQuery}
          onRecordInteract={recordInteract}
        />

        {loading && <p className={cx(controlStyles, 'empty-ring-note')}>Loading archival snapshot…</p>}
        {error && (
          <div className={cx(timeStyles, 'time-error-row')}>
            <p className={cx(controlStyles, 'empty-ring-note')}>
              {formatReaderLoadError(error, 'Unable to load archive records right now.')}
            </p>
            <button
              type="button"
              className={cx(controlStyles, 'pill-btn')}
              onClick={() => {
                reloadArchive();
              }}
            >
              Try again
            </button>
          </div>
        )}

        {snapshot && (
          <TimeSnapshotBody
            snapshot={snapshot}
            activeYear={activeYear}
            hasTimelineFilters={hasTimelineFilters}
            rawHasLanes={Boolean(rawSnapshot && rawSnapshot.lanes.length > 0)}
            hasNoArchiveEvents={Boolean(bundle && bundle.events.length === 0 && suggestedYears.length === 0)}
            canEdit={capabilities.canEdit}
            onboarding={onboarding}
            fallbackAnchorA={fallbackAnchors.a}
            fallbackAnchorB={fallbackAnchors.b}
            personThumbMap={personThumbMap}
            eventsById={eventsById}
            baseUrl={baseUrl}
            onResetFilters={handleResetFilters}
            onSelectYearWithSignal={handleSelectYearWithSignal}
          />
        )}
      </main>
      <KinloomFooter />
    </div>
  );
};
