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
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import atomStyles from '../components/Atoms.module.css';
import { EvidenceLegendPanel, EvidenceLegendTrigger } from '../components/EvidenceLegend.js';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { KinloomFooter } from '../components/KinloomFooter.js';
import { SharePageButton } from '../components/SharePageButton.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useOptionalOnboarding } from '../context/OnboardingContext.js';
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
              Historical Snapshot{' '}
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
            <SharePageButton
              pageTitle={`Historical Snapshot ${activeYear}`}
              className={joinClasses(cx(controlStyles, 'pill-btn'), 'print-hide')}
            />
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

export const TimePage: React.FC = () => {
  const { siteConfig, baseUrl, bundle, placesById, capabilities, loading, error, reloadArchive } =
    useArchiveData();
  const onboarding = useOptionalOnboarding();
  const [searchParams, setSearchParams] = useSearchParams();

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

  useEffect(() => {
    if (typeof document === 'undefined') {
      return undefined;
    }
    const prevPadding = document.documentElement.style.scrollPaddingTop;
    document.documentElement.style.scrollPaddingTop = 'calc(var(--topbar-height) + 64px)';
    return (): void => {
      document.documentElement.style.scrollPaddingTop = prevPadding;
    };
  }, []);

  const suggestedYears = useMemo(
    () => (bundle ? getSuggestedSnapshotYears(bundle, placesById, siteConfig.anchorYears) : []),
    [bundle, placesById, siteConfig.anchorYears]
  );

  const activeYear = urlYear ?? defaultYear ?? suggestedYears[0]?.year ?? 1860;

  useEffect(() => {
    if (!bundle || urlYear !== null) {
      return;
    }
    setSearchParams(buildTimeSearchParams({ year: activeYear, category, era }), { replace: true });
  }, [bundle, urlYear, activeYear, category, era, setSearchParams]);

  const commitTimeQuery = useCallback(
    (patch: Partial<{ year: number; category: TimeCategoryFilter; era: string }>, replace = false) => {
      setSearchParams(
        buildTimeSearchParams({
          year: patch.year ?? activeYear,
          category: patch.category ?? category,
          era: patch.era ?? era,
        }),
        { replace }
      );
    },
    [activeYear, category, era, setSearchParams]
  );

  const selectYear = useCallback(
    (nextYear: number, replace = false) => {
      commitTimeQuery({ year: nextYear }, replace);
    },
    [commitTimeQuery]
  );

  const recordInteract = useCallback(() => {
    onboarding?.recordSignal('map_or_time_interact');
  }, [onboarding]);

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
  const nearestSuggestedYears = [...suggestedYears].sort(
    (a, b) => Math.abs(a.year - activeYear) - Math.abs(b.year - activeYear)
  );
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
          onCommitQuery={(patch) => {
            commitTimeQuery(patch, false);
          }}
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
            fallbackAnchorA={nearestSuggestedYears[0]?.year}
            fallbackAnchorB={nearestSuggestedYears[1]?.year}
            personThumbMap={personThumbMap}
            eventsById={eventsById}
            baseUrl={baseUrl}
            onResetFilters={() => {
              commitTimeQuery({ category: 'all', era: 'all' }, false);
            }}
            onSelectYearWithSignal={(year) => {
              selectYear(year, false);
              recordInteract();
            }}
          />
        )}
      </main>
      <KinloomFooter />
    </div>
  );
};
