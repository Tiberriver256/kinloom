import { TIME_MAX_YEAR, TIME_MIN_YEAR } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArchivalToggleButton } from '../../components/ArchivalPrimitives.js';
import { Select } from '../../components/Select.js';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
import { useStickySubbarOffset } from '../../hooks/useStickySubbarOffset.js';
import { cx } from '../../lib/cx.js';
import type { RidgelineGeometry, TimeCategoryFilter } from '../../lib/timeFormatting.js';
import { TimeChevronIcon as ChevronIcon } from './TimeEntryCards.js';
import scrubberStyles from './TimeScrubber.module.css';
import { partitionDesktopAnchors } from './timeAnchorLayout.js';
import {
  type AvailableEraOption,
  attachMobileYearSheetScrollLock,
  attachMoreYearsDismissListeners,
  attachStickyScrubberObserver,
  computeSliderYearFromClientX,
  type SuggestedSnapshotYear,
} from './timePageDomHelpers.js';

const TIMELINE_CATEGORIES = (activeYear: number): readonly (readonly [TimeCategoryFilter, string])[] => [
  ['all', 'All records'],
  ['milestones', `In ${activeYear}`],
  ['residence', 'Residences'],
  ['cited', 'Cited only'],
  ['context', 'Local history'],
];

interface TimeSliderRowProps {
  readonly activeYear: number;
  readonly familyName: string;
  readonly ridgeline: RidgelineGeometry;
  readonly onSelectYear: (nextYear: number, replace: boolean) => void;
  readonly onCommitScrub?: (() => void) | undefined;
  readonly onRecordInteract: () => void;
}

const TimeSliderRow: React.FC<TimeSliderRowProps> = ({
  activeYear,
  familyName,
  ridgeline,
  onSelectYear,
  onCommitScrub,
  onRecordInteract,
}) => {
  const activePointerIdRef = useRef<number | null>(null);
  const pendingMoveRef = useRef<{ readonly inputEl: HTMLInputElement; readonly clientX: number } | null>(
    null
  );
  const moveRafRef = useRef<number | null>(null);

  const scrubAt = useCallback(
    (inputEl: HTMLInputElement, clientX: number) => {
      const nextVal = computeSliderYearFromClientX(inputEl, clientX);
      if (nextVal !== null && nextVal !== activeYear) {
        onSelectYear(nextVal, true);
        onRecordInteract();
      }
    },
    [activeYear, onSelectYear, onRecordInteract]
  );

  const scrubAtRef = useRef(scrubAt);
  useLayoutEffect(() => {
    scrubAtRef.current = scrubAt;
  }, [scrubAt]);

  const cancelPendingMove = useCallback(() => {
    if (moveRafRef.current !== null) {
      window.cancelAnimationFrame(moveRafRef.current);
      moveRafRef.current = null;
    }
    pendingMoveRef.current = null;
  }, []);

  const flushPendingMove = useCallback(() => {
    if (moveRafRef.current !== null) {
      window.cancelAnimationFrame(moveRafRef.current);
      moveRafRef.current = null;
    }
    const pending = pendingMoveRef.current;
    pendingMoveRef.current = null;
    if (pending) {
      scrubAtRef.current(pending.inputEl, pending.clientX);
    }
  }, []);

  useEffect(() => cancelPendingMove, [cancelPendingMove]);

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLInputElement>) => {
      activePointerIdRef.current = event.pointerId;
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        // Synthetic test events may omit an active pointer entry
      }
      scrubAt(event.currentTarget, event.clientX);
    },
    [scrubAt]
  );

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLInputElement>) => {
      if (activePointerIdRef.current !== event.pointerId) {
        return;
      }
      pendingMoveRef.current = { inputEl: event.currentTarget, clientX: event.clientX };
      if (moveRafRef.current === null) {
        moveRafRef.current = window.requestAnimationFrame(() => {
          moveRafRef.current = null;
          flushPendingMove();
        });
      }
    },
    [flushPendingMove]
  );

  const releasePointer = useCallback(
    (event: React.PointerEvent<HTMLInputElement>) => {
      if (activePointerIdRef.current !== event.pointerId) {
        return;
      }
      if (event.type === 'pointerup') {
        flushPendingMove();
      } else {
        cancelPendingMove();
      }
      activePointerIdRef.current = null;
      try {
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
          event.currentTarget.releasePointerCapture?.(event.pointerId);
        }
      } catch {
        // Ignore if already released
      }
      onCommitScrub?.();
    },
    [cancelPendingMove, flushPendingMove, onCommitScrub]
  );

  return (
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
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={releasePointer}
          onPointerCancel={releasePointer}
          onLostPointerCapture={releasePointer}
          onChange={(e) => {
            onSelectYear(Number(e.target.value), true);
            onRecordInteract();
          }}
          className={cx(scrubberStyles, 'ink-range-slider')}
          aria-label={
            familyName
              ? `Select year to inspect ${familyName} locations`
              : 'Select year to inspect archive locations'
          }
        />
      </div>
      <span className={cx(scrubberStyles, 'time-slider-bound')}>{TIME_MAX_YEAR}</span>
    </div>
  );
};

interface TimeAnchorStripProps {
  readonly activeYear: number;
  readonly yearSheetOpen: boolean;
  readonly displayedAnchors: readonly SuggestedSnapshotYear[];
  readonly overflowAnchors: readonly SuggestedSnapshotYear[];
  readonly moreYearsOpen: boolean;
  readonly onSetMoreYearsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly onSelectAnchor: (year: number, closeSheet: boolean, recordInteract: boolean) => void;
}

const TimeAnchorStrip: React.FC<TimeAnchorStripProps> = ({
  activeYear,
  yearSheetOpen,
  displayedAnchors,
  overflowAnchors,
  moreYearsOpen,
  onSetMoreYearsOpen,
  onSelectAnchor,
}) => {
  const moreYearsPanelId = useId();
  const moreYearsWrapRef = useRef<HTMLDivElement | null>(null);
  const moreYearsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const effectiveMoreYearsOpen = moreYearsOpen && overflowAnchors.length > 0;

  useEffect(() => {
    if (!effectiveMoreYearsOpen) {
      return undefined;
    }
    return attachMoreYearsDismissListeners(moreYearsWrapRef, moreYearsTriggerRef, () => {
      onSetMoreYearsOpen(false);
    });
  }, [effectiveMoreYearsOpen, onSetMoreYearsOpen]);

  return (
    <div className={cx(scrubberStyles, 'time-anchor-block')}>
      <span className={cx(scrubberStyles, 'time-anchor-caption')}>Year · people located</span>
      <div
        className={cx(scrubberStyles, 'time-anchor-strip')}
        role="group"
        aria-label="Jump to notable family years"
      >
        {displayedAnchors.map((m) => (
          <ArchivalToggleButton
            key={m.year}
            pressed={activeYear === m.year}
            className={cx(scrubberStyles, `time-anchor-btn ${activeYear === m.year ? 'active' : ''}`)}
            onClick={() => {
              onSelectAnchor(m.year, true, false);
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
          </ArchivalToggleButton>
        ))}

        {!yearSheetOpen && overflowAnchors.length > 0 && (
          <div ref={moreYearsWrapRef} className={cx(scrubberStyles, 'time-more-years-wrap')}>
            <button
              ref={moreYearsTriggerRef}
              type="button"
              className={cx(scrubberStyles, `time-more-years-btn${effectiveMoreYearsOpen ? ' active' : ''}`)}
              aria-expanded={effectiveMoreYearsOpen}
              aria-controls={moreYearsPanelId}
              onClick={() => {
                onSetMoreYearsOpen((open) => !open);
              }}
            >
              <span>More years ({overflowAnchors.length})</span>
              <ChevronIcon direction={effectiveMoreYearsOpen ? 'up' : 'down'} />
            </button>
            {effectiveMoreYearsOpen && (
              <div
                id={moreYearsPanelId}
                role="group"
                aria-label="Additional milestone years"
                className={cx(scrubberStyles, 'time-more-years-popover')}
              >
                {overflowAnchors.map((m) => (
                  <ArchivalToggleButton
                    key={m.year}
                    pressed={activeYear === m.year}
                    className={cx(
                      scrubberStyles,
                      `time-more-year-item${activeYear === m.year ? ' active' : ''}`
                    )}
                    onClick={() => {
                      onSelectAnchor(m.year, false, true);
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
                  </ArchivalToggleButton>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

interface TimeFilterRowProps {
  readonly activeYear: number;
  readonly category: TimeCategoryFilter;
  readonly era: string;
  readonly availableErasInYear: readonly AvailableEraOption[];
  readonly onCommitQuery: (patch: Partial<{ category: TimeCategoryFilter; era: string }>) => void;
}

const TimeFilterRow: React.FC<TimeFilterRowProps> = ({
  activeYear,
  category,
  era,
  availableErasInYear,
  onCommitQuery,
}) => (
  <div className={cx(scrubberStyles, 'time-filter-row')}>
    <div className={cx(scrubberStyles, 'time-anchor-caption time-filter-caption')}>Filter records</div>
    <div
      className={cx(scrubberStyles, 'time-filter-pills')}
      role="group"
      aria-label="Filter timeline entries"
    >
      {TIMELINE_CATEGORIES(activeYear).map(([catId, label]) => (
        <button
          key={catId}
          type="button"
          aria-pressed={category === catId}
          className={cx(scrubberStyles, `time-filter-pill${category === catId ? ' active' : ''}`)}
          onClick={() => {
            onCommitQuery({ category: catId });
          }}
        >
          {label}
        </button>
      ))}
    </div>

    {(availableErasInYear.length > 1 || era !== 'all') && (
      <Select
        variant="compact"
        className={cx(scrubberStyles, 'time-era-select')}
        aria-label="Filter timeline by migration era"
        value={era}
        onChange={(e) => {
          onCommitQuery({ era: e.target.value });
        }}
      >
        <option value="all">All Eras</option>
        {availableErasInYear.map((opt) => (
          <option key={opt.id} value={opt.id}>
            {opt.label} ({opt.count})
          </option>
        ))}
      </Select>
    )}
  </div>
);

interface TimeMobileDockBarProps {
  readonly activeYear: number;
  readonly prevAnchorYear: number | null;
  readonly nextAnchorYear: number | null;
  readonly suggestedYearsCount: number;
  readonly hasTimelineFilters: boolean;
  readonly yearSheetOpen: boolean;
  readonly onStepYear: (year: number) => void;
  readonly onToggleSheet: () => void;
}

const TimeMobileDockBar: React.FC<TimeMobileDockBarProps> = ({
  activeYear,
  prevAnchorYear,
  nextAnchorYear,
  suggestedYearsCount,
  hasTimelineFilters,
  yearSheetOpen,
  onStepYear,
  onToggleSheet,
}) => (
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
            onStepYear(prevAnchorYear);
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
          nextAnchorYear === null ? 'No later milestone year' : `Next milestone year (${nextAnchorYear})`
        }
        disabled={nextAnchorYear === null}
        onClick={() => {
          if (nextAnchorYear !== null) {
            onStepYear(nextAnchorYear);
          }
        }}
      >
        <ChevronIcon direction="right" />
      </button>
    </div>
    <button
      type="button"
      className={cx(scrubberStyles, `time-dock-jump-btn${hasTimelineFilters ? ' has-active-filter' : ''}`)}
      aria-expanded={yearSheetOpen}
      aria-controls="time-anchor-sheet"
      onClick={onToggleSheet}
    >
      <span>{suggestedYearsCount > 0 ? `Years (${suggestedYearsCount})` : 'Slide'}</span>
      {hasTimelineFilters && (
        <span className={cx(scrubberStyles, 'time-dock-filter-badge')}>
          <span className={cx(scrubberStyles, 'time-dock-filter-dot')} aria-hidden="true" />
          Filtered
        </span>
      )}
      <ChevronIcon direction={yearSheetOpen ? 'up' : 'down'} />
    </button>
  </div>
);

export interface TimeScrubberControlsProps {
  readonly activeYear: number;
  readonly familyName: string;
  readonly suggestedYears: readonly SuggestedSnapshotYear[];
  readonly prevAnchorYear: number | null;
  readonly nextAnchorYear: number | null;
  readonly ridgeline: RidgelineGeometry;
  readonly category: TimeCategoryFilter;
  readonly era: string;
  readonly hasTimelineFilters: boolean;
  readonly showFilterRow: boolean;
  readonly availableErasInYear: readonly AvailableEraOption[];
  readonly onSelectYear: (nextYear: number, replace: boolean) => void;
  readonly onCommitScrub?: (() => void) | undefined;
  readonly onCommitQuery: (patch: Partial<{ category: TimeCategoryFilter; era: string }>) => void;
  readonly onRecordInteract: () => void;
}

export const TimeScrubberControls: React.FC<TimeScrubberControlsProps> = ({
  activeYear,
  familyName,
  suggestedYears,
  prevAnchorYear,
  nextAnchorYear,
  ridgeline,
  category,
  era,
  hasTimelineFilters,
  showFilterRow,
  availableErasInYear,
  onSelectYear,
  onCommitScrub,
  onCommitQuery,
  onRecordInteract,
}) => {
  const [yearSheetOpen, setYearSheetOpen] = useState(false);
  const [moreYearsOpen, setMoreYearsOpen] = useState(false);
  const [isScrubberStuck, setIsScrubberStuck] = useState(false);
  const scrubberSentinelRef = useRef<HTMLDivElement | null>(null);
  const scrubberWrapRef = useRef<HTMLDivElement | null>(null);
  const sheetCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const yearSheetOpenRef = useRef(yearSheetOpen);

  useLayoutEffect(() => {
    yearSheetOpenRef.current = yearSheetOpen;
  }, [yearSheetOpen]);

  const yearSheetRef = useDialogFocusTrap<HTMLDivElement>({
    open: yearSheetOpen,
    onClose: () => {
      setYearSheetOpen(false);
    },
    initialFocusRef: sheetCloseBtnRef,
  });

  useEffect(() => (yearSheetOpen ? attachMobileYearSheetScrollLock() : undefined), [yearSheetOpen]);

  useEffect(
    () =>
      attachStickyScrubberObserver(scrubberSentinelRef, scrubberWrapRef, yearSheetOpenRef, (nextStuck) => {
        setIsScrubberStuck((current) => (current === nextStuck ? current : nextStuck));
      }),
    []
  );
  useStickySubbarOffset(scrubberWrapRef);

  const { primaryAnchors, overflowAnchors } = useMemo(
    () => partitionDesktopAnchors(suggestedYears, activeYear),
    [suggestedYears, activeYear]
  );

  const displayedAnchors = yearSheetOpen ? suggestedYears : primaryAnchors;
  const sheetDialogProps = yearSheetOpen
    ? {
        role: 'dialog' as const,
        'aria-modal': 'true' as const,
        'aria-label': 'Year scrubber and milestone years',
      }
    : {};

  return (
    <>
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
        <TimeMobileDockBar
          activeYear={activeYear}
          prevAnchorYear={prevAnchorYear}
          nextAnchorYear={nextAnchorYear}
          suggestedYearsCount={suggestedYears.length}
          hasTimelineFilters={hasTimelineFilters}
          yearSheetOpen={yearSheetOpen}
          onStepYear={(year) => {
            onSelectYear(year, false);
            setYearSheetOpen(false);
          }}
          onToggleSheet={() => {
            setYearSheetOpen((open) => !open);
          }}
        />
      </div>

      <div
        ref={yearSheetRef}
        id="time-anchor-sheet"
        {...sheetDialogProps}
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

        <TimeSliderRow
          activeYear={activeYear}
          familyName={familyName}
          ridgeline={ridgeline}
          onSelectYear={onSelectYear}
          onCommitScrub={onCommitScrub}
          onRecordInteract={onRecordInteract}
        />

        {suggestedYears.length > 0 && (
          <TimeAnchorStrip
            activeYear={activeYear}
            yearSheetOpen={yearSheetOpen}
            displayedAnchors={displayedAnchors}
            overflowAnchors={overflowAnchors}
            moreYearsOpen={moreYearsOpen}
            onSetMoreYearsOpen={setMoreYearsOpen}
            onSelectAnchor={(year, closeSheet, recordInteract) => {
              onSelectYear(year, false);
              if (closeSheet) {
                setYearSheetOpen(false);
              }
              setMoreYearsOpen(false);
              if (recordInteract) {
                onRecordInteract();
              }
            }}
          />
        )}

        {showFilterRow && (
          <TimeFilterRow
            activeYear={activeYear}
            category={category}
            era={era}
            availableErasInYear={availableErasInYear}
            onCommitQuery={onCommitQuery}
          />
        )}
      </div>
    </>
  );
};
