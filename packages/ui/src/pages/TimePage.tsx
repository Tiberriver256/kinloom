import type { ArchiveEvent } from '@kinloom/core';
import {
  buildPersonThumbMap,
  classifyMigrationStage,
  computeTimeSnapshot,
  DEFAULT_MIGRATION_ERAS,
  getSuggestedSnapshotYears,
  pickDefaultSnapshotYear,
  TIME_MAX_YEAR,
  TIME_MIN_YEAR,
} from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { EmptyStateNotice } from '../components/Atoms.js';
import atomStyles from '../components/Atoms.module.css';
import { EvidenceLegend } from '../components/EvidenceLegend.js';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { KinloomFooter } from '../components/KinloomFooter.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useOptionalOnboarding } from '../context/OnboardingContext.js';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { cx, joinClasses } from '../lib/cx.js';
import {
  buildRidgelineGeometry,
  buildTimeSearchParams,
  cleanTimeActivityNote,
  computeArchiveYearDensity,
  computeRangeValueFromPointer,
  filterTimeSnapshotByCategory,
  formatArchivalProse,
  formatCountWithUnit,
  formatYearSpan,
  parseTimeSearchParams,
  type TimeCategoryFilter,
} from '../lib/timeFormatting.js';
import { formatReaderLoadError, KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import controlStyles from '../styles/Controls.module.css';
import timeStyles from './TimePage.module.css';
import { TimeChevronIcon as ChevronIcon, TimeLocalNote, TimePersonCard } from './time/TimeEntryCards.js';
import scrubberStyles from './time/TimeScrubber.module.css';
import { partitionDesktopAnchors } from './time/timeAnchorLayout.js';

export const TimePage: React.FC = () => {
  const { siteConfig, baseUrl, bundle, placesById, capabilities, loading, error, reloadArchive } =
    useArchiveData();
  const onboarding = useOptionalOnboarding();
  const [searchParams, setSearchParams] = useSearchParams();
  const [yearSheetOpen, setYearSheetOpen] = useState(false);
  const [moreYearsOpen, setMoreYearsOpen] = useState(false);
  const [worldExpanded, setWorldExpanded] = useState(false);
  const moreYearsPanelId = useId();
  const moreYearsWrapRef = useRef<HTMLDivElement | null>(null);
  const scrubberSentinelRef = useRef<HTMLDivElement | null>(null);
  const scrubberWrapRef = useRef<HTMLDivElement | null>(null);
  const [isScrubberStuck, setIsScrubberStuck] = useState(false);
  const yearSheetOpenRef = useRef(yearSheetOpen);
  useLayoutEffect(() => {
    yearSheetOpenRef.current = yearSheetOpen;
  }, [yearSheetOpen]);
  const moreYearsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const sheetCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const yearSheetRef = useDialogFocusTrap<HTMLDivElement>({
    open: yearSheetOpen,
    onClose: () => {
      setYearSheetOpen(false);
    },
    initialFocusRef: sheetCloseBtnRef,
  });

  useEffect(() => {
    if (!yearSheetOpen || typeof document === 'undefined' || typeof window === 'undefined') {
      return undefined;
    }
    const isMobileViewport =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(max-width: 768px)').matches
        : window.innerWidth <= 768;
    if (!isMobileViewport) {
      return undefined;
    }
    const lockedScrollY = window.scrollY;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevHtmlOverscroll = document.documentElement.style.overscrollBehavior;
    const prevBodyPosition = document.body.style.position;
    const prevBodyTop = document.body.style.top;
    const prevBodyLeft = document.body.style.left;
    const prevBodyRight = document.body.style.right;
    const prevBodyWidth = document.body.style.width;
    document.documentElement.style.overflow = 'hidden';
    document.documentElement.style.overscrollBehavior = 'contain';
    document.body.style.position = 'fixed';
    document.body.style.top = `-${lockedScrollY}px`;
    document.body.style.left = '0';
    document.body.style.right = '0';
    document.body.style.width = '100%';
    return (): void => {
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.documentElement.style.overscrollBehavior = prevHtmlOverscroll;
      document.body.style.position = prevBodyPosition;
      document.body.style.top = prevBodyTop;
      document.body.style.left = prevBodyLeft;
      document.body.style.right = prevBodyRight;
      document.body.style.width = prevBodyWidth;
      if (typeof window.scrollTo === 'function') {
        try {
          window.scrollTo(0, lockedScrollY);
        } catch {
          // Non-browser test environments may omit window.scrollTo
        }
      }
    };
  }, [yearSheetOpen]);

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

  const defaultYear = useMemo(() => {
    if (!bundle) {
      return null;
    }
    return pickDefaultSnapshotYear(bundle, placesById, siteConfig.anchorYears);
  }, [bundle, placesById, siteConfig.anchorYears]);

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

  const suggestedYears = useMemo(() => {
    if (!bundle) {
      return [];
    }
    return getSuggestedSnapshotYears(bundle, placesById, siteConfig.anchorYears);
  }, [bundle, placesById, siteConfig.anchorYears]);

  const activeYear = urlYear ?? defaultYear ?? suggestedYears[0]?.year ?? 1860;

  useEffect(() => {
    if (!bundle || urlYear !== null) {
      return;
    }
    setSearchParams(buildTimeSearchParams({ year: activeYear, category, era }), { replace: true });
  }, [bundle, urlYear, activeYear, category, era, setSearchParams]);

  const commitTimeQuery = useCallback(
    (patch: Partial<{ year: number; category: TimeCategoryFilter; era: string }>, replace = false) => {
      const nextParams = buildTimeSearchParams({
        year: patch.year ?? activeYear,
        category: patch.category ?? category,
        era: patch.era ?? era,
      });
      setSearchParams(nextParams, { replace });
    },
    [activeYear, category, era, setSearchParams]
  );

  const selectYear = useCallback(
    (nextYear: number, replace = false) => {
      commitTimeQuery({ year: nextYear }, replace);
    },
    [commitTimeQuery]
  );

  const scrubSliderAtClientX = useCallback(
    (inputEl: HTMLInputElement, clientX: number) => {
      const rect = inputEl.getBoundingClientRect();
      const computedThumb =
        typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
          ? Number.parseFloat(window.getComputedStyle(inputEl).getPropertyValue('--slider-thumb-size'))
          : Number.NaN;
      const fallbackThumb = typeof window !== 'undefined' && window.innerWidth <= 768 ? 22 : 16;
      const thumbSizePx = Number.isFinite(computedThumb) && computedThumb > 0 ? computedThumb : fallbackThumb;
      const nextVal = computeRangeValueFromPointer({
        clientX,
        trackLeft: rect.left,
        trackWidth: rect.width,
        min: TIME_MIN_YEAR,
        max: TIME_MAX_YEAR,
        step: 1,
        thumbSizePx,
      });
      if (nextVal !== null && nextVal !== activeYear) {
        selectYear(nextVal, true);
        onboarding?.recordSignal('map_or_time_interact');
      }
    },
    [activeYear, selectYear, onboarding]
  );

  const handleSliderPointerDown = useCallback(
    (event: React.PointerEvent<HTMLInputElement>) => {
      activePointerIdRef.current = event.pointerId;
      if (typeof event.currentTarget.setPointerCapture === 'function') {
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Synthetic test events may omit an active pointer entry
        }
      }
      scrubSliderAtClientX(event.currentTarget, event.clientX);
    },
    [scrubSliderAtClientX]
  );

  const handleSliderPointerMove = useCallback(
    (event: React.PointerEvent<HTMLInputElement>) => {
      if (activePointerIdRef.current !== event.pointerId) {
        return;
      }
      scrubSliderAtClientX(event.currentTarget, event.clientX);
    },
    [scrubSliderAtClientX]
  );

  const releaseSliderPointer = useCallback((event: React.PointerEvent<HTMLInputElement>) => {
    if (activePointerIdRef.current !== event.pointerId) {
      return;
    }
    activePointerIdRef.current = null;
    if (typeof event.currentTarget.releasePointerCapture === 'function') {
      try {
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore if already released
      }
    }
  }, []);

  const { primaryAnchors, overflowAnchors } = useMemo(
    () => partitionDesktopAnchors(suggestedYears, activeYear),
    [suggestedYears, activeYear]
  );

  const displayedAnchors = yearSheetOpen ? suggestedYears : primaryAnchors;

  useEffect(() => {
    if (!moreYearsOpen) {
      return undefined;
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && moreYearsWrapRef.current?.contains(target)) {
        return;
      }
      setMoreYearsOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMoreYearsOpen(false);
        moreYearsTriggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return (): void => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [moreYearsOpen]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    let pendingFrame = false;
    let rafId: number | null = null;

    const updateStuck = (): void => {
      pendingFrame = false;
      rafId = null;
      if (yearSheetOpenRef.current || document.body.style.position === 'fixed') {
        return;
      }
      const sentinel = scrubberSentinelRef.current;
      const wrap = scrubberWrapRef.current;
      if (!sentinel || !wrap) {
        return;
      }
      const computedTop =
        typeof window.getComputedStyle === 'function'
          ? Number.parseFloat(window.getComputedStyle(wrap).top)
          : 0;
      const stickyTop = Number.isFinite(computedTop) ? computedTop : 0;
      const nextStuck = window.scrollY > 0 && sentinel.getBoundingClientRect().top <= stickyTop + 2;
      setIsScrubberStuck((current) => (current === nextStuck ? current : nextStuck));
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

  useEffect(() => {
    if (overflowAnchors.length === 0 && moreYearsOpen) {
      setMoreYearsOpen(false);
    }
  }, [overflowAnchors.length, moreYearsOpen]);

  const rawSnapshot = useMemo(() => {
    if (!bundle) {
      return null;
    }
    return computeTimeSnapshot(bundle, activeYear, placesById);
  }, [bundle, activeYear, placesById]);

  const eventsById = useMemo(() => {
    if (!bundle) {
      return new Map<string, ArchiveEvent>();
    }
    return new Map(bundle.events.map((ev) => [ev.id, ev]));
  }, [bundle]);

  const snapshot = useMemo(() => {
    if (!rawSnapshot) {
      return null;
    }
    return filterTimeSnapshotByCategory({
      snapshot: rawSnapshot,
      category,
      era,
      eventsById,
      placesById,
      migrationEras,
    });
  }, [rawSnapshot, category, era, eventsById, placesById, migrationEras]);

  const availableErasInYear = useMemo(() => {
    if (!rawSnapshot) {
      return [];
    }
    const stageCounts = new Map<string, number>();
    for (const lane of rawSnapshot.lanes) {
      const stageId = classifyMigrationStage(lane.place, migrationEras, rawSnapshot.year);
      stageCounts.set(stageId, (stageCounts.get(stageId) ?? 0) + lane.people.length);
    }
    return migrationEras
      .filter((item) => (stageCounts.get(item.id) ?? 0) > 0 || item.id === era)
      .map((item) => ({ id: item.id, label: item.label, count: stageCounts.get(item.id) ?? 0 }));
  }, [rawSnapshot, migrationEras, era]);

  const yearDensity = useMemo(() => {
    if (!bundle) {
      return [];
    }
    return computeArchiveYearDensity(bundle, TIME_MIN_YEAR, TIME_MAX_YEAR);
  }, [bundle]);

  const ridgeline = useMemo(
    () => buildRidgelineGeometry(yearDensity, activeYear, 400, 28),
    [yearDensity, activeYear]
  );

  const personThumbMap = useMemo(() => {
    if (!bundle) {
      return new Map<string, string>();
    }
    return buildPersonThumbMap(bundle);
  }, [bundle]);

  const prevAnchorYear = useMemo(() => {
    let candidate: number | null = null;
    for (const item of suggestedYears) {
      if (item.year < activeYear) {
        candidate = item.year;
      }
    }
    return candidate;
  }, [suggestedYears, activeYear]);

  const nextAnchorYear = useMemo(() => {
    for (const item of suggestedYears) {
      if (item.year > activeYear) {
        return item.year;
      }
    }
    return null;
  }, [suggestedYears, activeYear]);

  const locatedCount = useMemo(() => {
    if (!snapshot) {
      return 0;
    }
    return snapshot.lanes.reduce((sum, lane) => sum + lane.people.length, 0);
  }, [snapshot]);

  const townCount = snapshot ? snapshot.lanes.length : 0;
  const primaryMacroEvent = snapshot?.macroEvents[0] ?? null;
  const extraMacroCount = snapshot ? Math.max(0, snapshot.macroEvents.length - 1) : 0;
  const nearestSuggestedYears = [...suggestedYears].sort(
    (a, b) => Math.abs(a.year - activeYear) - Math.abs(b.year - activeYear)
  );
  const fallbackAnchorA = nearestSuggestedYears[0]?.year;
  const fallbackAnchorB = nearestSuggestedYears[1]?.year;
  const hasTimelineFilters = category !== 'all' || era !== 'all';

  return (
    <div>
      <ExplorerTopBar />
      <main id="main-content" className={cx(timeStyles, 'time-page')}>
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
            {snapshot && (
              <div className={cx(timeStyles, 'time-header-summary')} aria-live="polite">
                {locatedCount}
                {'\u00A0'}located · {formatCountWithUnit(townCount, 'town')}
              </div>
            )}
          </div>
        </header>

        <div className={cx(timeStyles, 'time-legend-wrap')}>
          <EvidenceLegend showRegistryLink />
        </div>

        {yearSheetOpen && (
          <button
            type="button"
            tabIndex={-1}
            className={cx(scrubberStyles, 'time-dock-scrim')}
            aria-label="Close milestone year picker"
            onClick={() => {
              setYearSheetOpen(false);
            }}
          />
        )}

        <div
          ref={scrubberSentinelRef}
          className={cx(scrubberStyles, 'time-scrubber-sentinel')}
          data-sticky-subbar-sentinel="true"
          aria-hidden="true"
        />
        <div
          ref={scrubberWrapRef}
          data-stuck={isScrubberStuck ? 'true' : 'false'}
          className={cx(scrubberStyles, `time-scrubber-wrap print-hide ${yearSheetOpen ? 'sheet-open' : ''}`)}
        >
          <div className={cx(scrubberStyles, 'time-mobile-dock-bar')}>
            <div className={cx(scrubberStyles, 'time-dock-stepper')}>
              <button
                type="button"
                className={cx(scrubberStyles, 'time-dock-step-btn')}
                aria-label={
                  prevAnchorYear === null
                    ? 'No earlier milestone year'
                    : `Previous milestone year (${prevAnchorYear})`
                }
                disabled={prevAnchorYear === null}
                onClick={() => {
                  if (prevAnchorYear !== null) {
                    selectYear(prevAnchorYear, false);
                    setYearSheetOpen(false);
                  }
                }}
              >
                <ChevronIcon direction="left" />
              </button>
              <span className={cx(scrubberStyles, 'time-dock-year-readout')} aria-hidden="true">
                {activeYear}
              </span>
              <button
                type="button"
                className={cx(scrubberStyles, 'time-dock-step-btn')}
                aria-label={
                  nextAnchorYear === null
                    ? 'No later milestone year'
                    : `Next milestone year (${nextAnchorYear})`
                }
                disabled={nextAnchorYear === null}
                onClick={() => {
                  if (nextAnchorYear !== null) {
                    selectYear(nextAnchorYear, false);
                    setYearSheetOpen(false);
                  }
                }}
              >
                <ChevronIcon direction="right" />
              </button>
            </div>
            <button
              type="button"
              className={cx(
                scrubberStyles,
                `time-dock-jump-btn${hasTimelineFilters ? ' has-active-filter' : ''}`
              )}
              aria-expanded={yearSheetOpen}
              aria-controls="time-anchor-sheet"
              onClick={() => {
                setYearSheetOpen((open) => !open);
              }}
            >
              <span>{suggestedYears.length > 0 ? `Years (${suggestedYears.length})` : 'Slide'}</span>
              {hasTimelineFilters && (
                <span className={cx(scrubberStyles, 'time-dock-filter-badge')}>
                  <span className={cx(scrubberStyles, 'time-dock-filter-dot')} aria-hidden="true" />
                  Filtered
                </span>
              )}
              <ChevronIcon direction={yearSheetOpen ? 'up' : 'down'} />
            </button>
          </div>
        </div>

        {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: responsive mobile drawer becomes modal dialog when expanded on small viewports */}
        <div
          ref={yearSheetRef}
          id="time-anchor-sheet"
          role={yearSheetOpen ? 'dialog' : undefined}
          aria-modal={yearSheetOpen ? 'true' : undefined}
          aria-label={yearSheetOpen ? 'Year scrubber and milestone years' : undefined}
          className={cx(scrubberStyles, `time-anchor-sheet print-hide ${yearSheetOpen ? 'open' : ''}`)}
        >
          <div className={cx(scrubberStyles, 'time-sheet-header')}>
            <div className={cx(scrubberStyles, 'time-sheet-heading')}>
              <span className={cx(scrubberStyles, 'time-sheet-title')}>Year &amp; milestones</span>
              <span className={cx(scrubberStyles, 'time-sheet-year-readout')} aria-live="polite">
                {activeYear}
              </span>
            </div>
            <button
              ref={sheetCloseBtnRef}
              type="button"
              className={cx(scrubberStyles, 'time-sheet-close')}
              onClick={() => {
                setYearSheetOpen(false);
              }}
            >
              Close
            </button>
          </div>

          <div className={cx(scrubberStyles, 'time-slider-row')}>
            <span className={cx(scrubberStyles, 'time-slider-bound')}>{TIME_MIN_YEAR}</span>
            <div className={cx(scrubberStyles, 'time-slider-track-wrap')}>
              {ridgeline.hasData && (
                <svg
                  className={cx(scrubberStyles, 'time-density-ridgeline')}
                  viewBox="0 0 400 28"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <path d={ridgeline.areaPath} fill="var(--accent-primary)" fillOpacity="0.16" />
                  <path
                    d={ridgeline.linePath}
                    fill="none"
                    stroke="var(--accent-primary)"
                    strokeOpacity="0.45"
                    strokeWidth="1.2"
                    vectorEffect="non-scaling-stroke"
                  />
                  <line
                    x1={ridgeline.activeX}
                    y1={0}
                    x2={ridgeline.activeX}
                    y2={28}
                    stroke="var(--surface-canvas)"
                    strokeWidth="3.2"
                    vectorEffect="non-scaling-stroke"
                  />
                  <line
                    x1={ridgeline.activeX}
                    y1={0}
                    x2={ridgeline.activeX}
                    y2={28}
                    stroke="var(--accent-primary)"
                    strokeOpacity="0.72"
                    strokeWidth="1.4"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
              )}
              <input
                type="range"
                min={TIME_MIN_YEAR}
                max={TIME_MAX_YEAR}
                step={1}
                value={activeYear}
                onPointerDown={handleSliderPointerDown}
                onPointerMove={handleSliderPointerMove}
                onPointerUp={releaseSliderPointer}
                onPointerCancel={releaseSliderPointer}
                onLostPointerCapture={releaseSliderPointer}
                onChange={(e) => {
                  selectYear(Number(e.target.value), true);
                  onboarding?.recordSignal('map_or_time_interact');
                }}
                className={cx(scrubberStyles, 'ink-range-slider')}
                aria-label={
                  siteConfig.site.familyName
                    ? `Select year to inspect ${siteConfig.site.familyName} locations`
                    : 'Select year to inspect archive locations'
                }
              />
            </div>
            <span className={cx(scrubberStyles, 'time-slider-bound')}>{TIME_MAX_YEAR}</span>
          </div>

          {suggestedYears.length > 0 && (
            <div className={cx(scrubberStyles, 'time-anchor-block')}>
              <div className={cx(scrubberStyles, 'time-anchor-caption')}>Year · people located</div>
              <div
                className={cx(scrubberStyles, 'time-anchor-strip')}
                role="group"
                aria-label="Jump to notable family years"
              >
                {displayedAnchors.map((m) => (
                  <button
                    key={m.year}
                    type="button"
                    className={cx(scrubberStyles, `time-anchor-btn ${activeYear === m.year ? 'active' : ''}`)}
                    onClick={() => {
                      selectYear(m.year, false);
                      setYearSheetOpen(false);
                      setMoreYearsOpen(false);
                    }}
                    aria-label={`${m.label}: ${m.locatedCount} located of ${m.aliveCount} alive in ${m.year}`}
                    title={`${m.year}: ${m.locatedCount} located of ${m.aliveCount} alive in ${m.year}`}
                  >
                    <span className={cx(scrubberStyles, 'time-anchor-year')}>{m.label}</span>
                    <span className={cx(scrubberStyles, 'time-anchor-sep')} aria-hidden="true">
                      ·
                    </span>
                    <span className={cx(scrubberStyles, 'time-anchor-count')} aria-hidden="true">
                      {m.locatedCount}
                    </span>
                  </button>
                ))}

                {!yearSheetOpen && overflowAnchors.length > 0 && (
                  <div ref={moreYearsWrapRef} className={cx(scrubberStyles, 'time-more-years-wrap')}>
                    <button
                      ref={moreYearsTriggerRef}
                      type="button"
                      className={cx(scrubberStyles, `time-more-years-btn${moreYearsOpen ? ' active' : ''}`)}
                      aria-expanded={moreYearsOpen}
                      aria-controls={moreYearsPanelId}
                      onClick={() => {
                        setMoreYearsOpen((open) => !open);
                      }}
                    >
                      <span>More years ({overflowAnchors.length})</span>
                      <ChevronIcon direction={moreYearsOpen ? 'up' : 'down'} />
                    </button>
                    {moreYearsOpen && (
                      <div
                        id={moreYearsPanelId}
                        role="group"
                        aria-label="Additional milestone years"
                        className={cx(scrubberStyles, 'time-more-years-popover')}
                      >
                        {overflowAnchors.map((m) => (
                          <button
                            key={m.year}
                            type="button"
                            className={cx(
                              scrubberStyles,
                              `time-more-year-item${activeYear === m.year ? ' active' : ''}`
                            )}
                            onClick={() => {
                              selectYear(m.year, false);
                              setMoreYearsOpen(false);
                              onboarding?.recordSignal('map_or_time_interact');
                            }}
                            aria-label={`${m.label}: ${m.locatedCount} located of ${m.aliveCount} alive in ${m.year}`}
                            title={`${m.year}: ${m.locatedCount} located of ${m.aliveCount} alive in ${m.year}`}
                          >
                            <span className={cx(scrubberStyles, 'time-anchor-year')}>{m.label}</span>
                            <span className={cx(scrubberStyles, 'time-anchor-sep')} aria-hidden="true">
                              ·
                            </span>
                            <span className={cx(scrubberStyles, 'time-anchor-count')} aria-hidden="true">
                              {m.locatedCount}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {rawSnapshot && (rawSnapshot.lanes.length > 0 || hasTimelineFilters) && (
            <div className={cx(scrubberStyles, 'time-filter-row')}>
              <div className={cx(scrubberStyles, 'time-anchor-caption time-filter-caption')}>
                Filter records
              </div>
              <div
                className={cx(scrubberStyles, 'time-filter-pills')}
                role="group"
                aria-label="Filter timeline entries"
              >
                {(
                  [
                    ['all', 'All records'],
                    ['milestones', `In ${activeYear}`],
                    ['residence', 'Residences'],
                    ['cited', 'Cited only'],
                    ['context', 'Local news'],
                  ] as const
                ).map(([catId, label]) => (
                  <button
                    key={catId}
                    type="button"
                    aria-pressed={category === catId}
                    className={cx(scrubberStyles, `time-filter-pill${category === catId ? ' active' : ''}`)}
                    onClick={() => {
                      commitTimeQuery({ category: catId }, false);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {(availableErasInYear.length > 1 || era !== 'all') && (
                <select
                  className={cx(scrubberStyles, 'time-era-select')}
                  aria-label="Filter timeline by migration era"
                  value={era}
                  onChange={(e) => {
                    commitTimeQuery({ era: e.target.value }, false);
                  }}
                >
                  <option value="all">All Eras</option>
                  {availableErasInYear.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label} ({opt.count})
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
        </div>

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
          <>
            {snapshot.macroEvents.length > 0 && primaryMacroEvent && (
              <section
                className={cx(timeStyles, `time-macro-ribbon ${worldExpanded ? 'is-expanded' : ''}`)}
                aria-label={`Wider world events in ${activeYear}`}
              >
                <div className={cx(timeStyles, 'time-ribbon-label')}>
                  <span>Wider world</span>
                </div>
                <button
                  type="button"
                  className={cx(scrubberStyles, 'time-macro-toggle')}
                  aria-expanded={worldExpanded}
                  onClick={() => {
                    setWorldExpanded((open) => !open);
                  }}
                >
                  <span className={cx(scrubberStyles, 'time-macro-toggle-main')}>
                    <span className={cx(scrubberStyles, 'time-macro-toggle-tag')}>World</span>
                    <strong className={cx(scrubberStyles, 'time-macro-toggle-title')}>
                      {formatArchivalProse(primaryMacroEvent.title)}
                    </strong>
                    {extraMacroCount > 0 && (
                      <span className={cx(scrubberStyles, 'time-macro-toggle-more')}>+{extraMacroCount}</span>
                    )}
                  </span>
                  <span className={cx(scrubberStyles, 'time-macro-toggle-action')}>
                    <span>{worldExpanded ? 'Hide' : 'Read'}</span>
                    <ChevronIcon direction={worldExpanded ? 'up' : 'down'} />
                  </span>
                </button>
                <div className={cx(timeStyles, 'time-macro-items')}>
                  {snapshot.macroEvents.map((ev) => (
                    <div key={ev.id} className={cx(timeStyles, 'time-macro-item')}>
                      <span className={cx(timeStyles, 'time-macro-year')}>{ev.display_date}</span>
                      <strong>{formatArchivalProse(ev.title)}</strong>
                      {ev.summary && (
                        <span className={cx(timeStyles, 'time-macro-summary')}>
                          {' '}
                          — {formatArchivalProse(ev.summary)}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {snapshot.lanes.length === 0 ? (
              hasTimelineFilters && rawSnapshot && rawSnapshot.lanes.length > 0 ? (
                <section className={cx(timeStyles, 'time-empty-state')}>
                  <EmptyStateNotice
                    title={`No ${activeYear} records match the active timeline filter.`}
                    body="Clear the category or migration era filter to view all documented locations for this year."
                    action={
                      <button
                        type="button"
                        className={cx(controlStyles, 'pill-btn')}
                        onClick={() => {
                          commitTimeQuery({ category: 'all', era: 'all' }, false);
                        }}
                      >
                        Reset timeline filters
                      </button>
                    }
                  />
                </section>
              ) : bundle && bundle.events.length === 0 && suggestedYears.length === 0 ? (
                <section className={cx(timeStyles, 'time-empty-state')}>
                  <EmptyStateNotice
                    eyebrow="Timeline"
                    title="No dated milestones recorded yet"
                    body="Dated births, residences, and census events populate town lanes across centuries."
                    action={
                      capabilities.canEdit ? (
                        <Link to="/" className={cx(controlStyles, 'pill-btn active')}>
                          Add a person or milestone
                        </Link>
                      ) : (
                        <Link to="/" className={cx(controlStyles, 'pill-btn active')}>
                          Browse People
                        </Link>
                      )
                    }
                    secondaryAction={
                      onboarding ? (
                        <button
                          type="button"
                          className={cx(controlStyles, 'pill-btn')}
                          onClick={() => {
                            onboarding.openGuide('core-map-timeline');
                          }}
                        >
                          Watch Timeline tutorial
                        </button>
                      ) : undefined
                    }
                  />
                </section>
              ) : (
                <section className={cx(timeStyles, 'time-empty-state')}>
                  <EmptyStateNotice
                    title={`${KINLOOM_VOCABULARY.time.emptyStatePrefix} ${activeYear}.`}
                    body={
                      fallbackAnchorA !== undefined
                        ? 'Select a documented milestone year below to inspect where relatives lived.'
                        : 'Move the year scrubber above to inspect another decade in the archive.'
                    }
                    action={
                      fallbackAnchorA !== undefined ? (
                        <button
                          type="button"
                          className={cx(atomStyles, 'ink-inline-btn')}
                          onClick={() => {
                            selectYear(fallbackAnchorA, false);
                            onboarding?.recordSignal('map_or_time_interact');
                          }}
                        >
                          {fallbackAnchorA}
                        </button>
                      ) : undefined
                    }
                    secondaryAction={
                      fallbackAnchorB !== undefined ? (
                        <button
                          type="button"
                          className={cx(atomStyles, 'ink-inline-btn')}
                          onClick={() => {
                            selectYear(fallbackAnchorB, false);
                            onboarding?.recordSignal('map_or_time_interact');
                          }}
                        >
                          {fallbackAnchorB}
                        </button>
                      ) : undefined
                    }
                  />
                </section>
              )
            ) : (
              <section
                className={cx(timeStyles, 'time-lanes')}
                aria-label={`Town and homestead lanes in ${activeYear}`}
              >
                {snapshot.lanes.map((lane) => (
                  <article key={lane.place.id} className={cx(timeStyles, 'time-lane')}>
                    <div className={cx(timeStyles, 'time-lane-header')}>
                      <div className={cx(timeStyles, 'time-lane-title-row')}>
                        <h2 className={cx(timeStyles, 'time-lane-place')}>
                          <Link to={`/place/${lane.place.slug}`}>{lane.place.name}</Link>
                        </h2>
                        <div className={cx(timeStyles, 'time-lane-meta')}>
                          <span>{formatCountWithUnit(lane.people.length, 'relative')}</span>
                        </div>
                      </div>
                      <div className={cx(timeStyles, 'time-lane-sub')}>{lane.place.full_name}</div>
                    </div>

                    <div className={cx(timeStyles, 'time-lane-body')}>
                      <div className={cx(timeStyles, 'time-people-row')}>
                        {lane.people.map((entry) => (
                          <TimePersonCard
                            key={entry.person.id}
                            entry={entry}
                            activeYear={activeYear}
                            personThumbMap={personThumbMap}
                            baseUrl={baseUrl}
                            sourceEvent={
                              (entry.nearestEventId ? eventsById.get(entry.nearestEventId) : null) ?? null
                            }
                          />
                        ))}
                      </div>

                      {lane.localEvents.length > 0 && (
                        <aside
                          className={cx(timeStyles, 'time-lane-local')}
                          aria-label={`Local dispatches near ${lane.place.name}`}
                        >
                          <div className={cx(timeStyles, 'time-local-heading')}>Local weather and news</div>
                          {lane.localEvents.map((ev) => (
                            <TimeLocalNote key={ev.id} ev={ev} />
                          ))}
                        </aside>
                      )}
                    </div>
                  </article>
                ))}
              </section>
            )}

            {snapshot.unlocatedPeople.length > 0 && (
              <section
                className={cx(timeStyles, 'time-unlocated-section')}
                aria-label={KINLOOM_VOCABULARY.time.unlocatedAria}
              >
                <h2 className={cx(controlStyles, 'section-heading')}>
                  {KINLOOM_VOCABULARY.time.unlocatedHeadingPrefix} {activeYear} ·{' '}
                  {KINLOOM_VOCABULARY.time.unlocatedHeadingSuffix} ({snapshot.unlocatedPeople.length})
                </h2>
                <div className={cx(timeStyles, 'time-unlocated-list')}>
                  {snapshot.unlocatedPeople.map((entry) => {
                    const sourceEvent = entry.nearestEventId ? eventsById.get(entry.nearestEventId) : null;
                    return (
                      <Link
                        key={entry.person.id}
                        to={
                          entry.nearestEventId
                            ? `/person/${entry.person.slug}?event=${entry.nearestEventId}`
                            : `/person/${entry.person.slug}`
                        }
                        className={cx(timeStyles, 'time-unlocated-row')}
                      >
                        <span className={cx(timeStyles, 'time-unlocated-name')}>
                          {entry.person.full_name}
                        </span>
                        <span className={cx(timeStyles, 'time-unlocated-years')}>
                          {entry.age === null ? '' : `age\u00A0${entry.age} · `}
                          {formatYearSpan(entry.person.birth_year || '?', entry.person.death_year || '?')}
                        </span>
                        <span className={cx(timeStyles, 'time-unlocated-note')}>
                          {cleanTimeActivityNote(entry.activityNote, sourceEvent)}
                        </span>
                      </Link>
                    );
                  })}
                </div>
              </section>
            )}
          </>
        )}
      </main>
      <KinloomFooter />
    </div>
  );
};
