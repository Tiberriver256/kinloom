import type { MapJourneyState, MigrationStop } from '@kinloom/core';
import { journeyNext, journeyPlayToggle, journeyPrev, journeyReset, journeyScrub } from '@kinloom/core';
import type React from 'react';
import { useCallback, useRef } from 'react';
import { ArchivalToggleButton } from '../../components/ArchivalPrimitives.js';
import canvasSurfaceStyles from '../../components/CanvasSurfacePrimitives.module.css';
import { cx, joinClasses } from '../../lib/cx.js';
import { computeRangeValueFromPointer } from '../../lib/timeFormatting.js';
import controlStyles from '../../styles/Controls.module.css';
import mapStyles from '../MapPage.module.css';

const PAUSE_ICON_PATH = 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z';

interface MapPlaybackSliderProps {
  readonly stops: readonly MigrationStop[];
  readonly stopIds: readonly string[];
  readonly stepIndex: number;
  readonly journey: MapJourneyState;
  readonly yearSpanLabel: string;
  readonly metricLabel: string;
  readonly onApplyJourney: (next: MapJourneyState, options?: { readonly replaceUrl?: boolean }) => void;
}

const MapPlaybackSlider: React.FC<MapPlaybackSliderProps> = ({
  stops,
  stopIds,
  stepIndex,
  journey,
  yearSpanLabel,
  metricLabel,
  onApplyJourney,
}) => {
  const activePointerIdRef = useRef<number | null>(null);
  const maxIndex = Math.max(0, stops.length - 1);
  const sliderIndex = stepIndex < 0 ? maxIndex : stepIndex;
  const sliderStop = stops[sliderIndex];
  const sliderValueText = sliderStop
    ? `Stop ${sliderIndex + 1} of ${stops.length}: ${sliderStop.year}, ${sliderStop.place.name}`
    : 'No stops';

  const scrubAtClientX = useCallback(
    (inputEl: HTMLInputElement, clientX: number) => {
      if (stops.length === 0) {
        return;
      }
      const rect = inputEl.getBoundingClientRect();
      const nextIdx = computeRangeValueFromPointer({
        clientX,
        trackLeft: rect.left,
        trackWidth: rect.width,
        min: 0,
        max: maxIndex,
        step: 1,
        thumbSizePx: 18,
      });
      if (nextIdx !== null && nextIdx !== stepIndex) {
        onApplyJourney(journeyScrub(journey, nextIdx, [...stopIds]), { replaceUrl: true });
      }
    },
    [stops.length, maxIndex, stepIndex, onApplyJourney, journey, stopIds]
  );

  const handleRangePointerDown = useCallback(
    (event: React.PointerEvent<HTMLInputElement>) => {
      if (stops.length <= 1) {
        return;
      }
      activePointerIdRef.current = event.pointerId;
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        // Synthetic test events may omit an active pointer entry
      }
      scrubAtClientX(event.currentTarget, event.clientX);
    },
    [stops.length, scrubAtClientX]
  );

  const handleRangePointerMove = useCallback(
    (event: React.PointerEvent<HTMLInputElement>) => {
      if (activePointerIdRef.current === event.pointerId) {
        scrubAtClientX(event.currentTarget, event.clientX);
      }
    },
    [scrubAtClientX]
  );

  const releasePointer = useCallback((event: React.PointerEvent<HTMLInputElement>) => {
    if (activePointerIdRef.current !== event.pointerId) {
      return;
    }
    activePointerIdRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      }
    } catch {
      // Ignore if already released
    }
  }, []);

  return (
    <div className={cx(mapStyles, 'map-playback-slider')}>
      <input
        type="range"
        min={0}
        max={maxIndex}
        value={sliderIndex}
        onPointerDown={handleRangePointerDown}
        onPointerMove={handleRangePointerMove}
        onPointerUp={releasePointer}
        onPointerCancel={releasePointer}
        onLostPointerCapture={releasePointer}
        onChange={(event) => {
          onApplyJourney(journeyScrub(journey, Number(event.target.value), [...stopIds]), {
            replaceUrl: true,
          });
        }}
        aria-label="Scrub migration timeline stop"
        aria-valuetext={sliderValueText}
        className={cx(mapStyles, 'map-range-input')}
      />
      <span className={cx(mapStyles, 'map-playback-stat')}>
        {yearSpanLabel} · {metricLabel}
      </span>
    </div>
  );
};

export interface MapPlaybackBarProps {
  readonly playIconPath: string;
  readonly stops: readonly MigrationStop[];
  readonly stopIds: readonly string[];
  readonly stepIndex: number;
  readonly playing: boolean;
  readonly journey: MapJourneyState;
  readonly selectedPersonId: string;
  readonly selectedEraId: string;
  readonly yearSpanLabel: string;
  readonly metricLabel: string;
  readonly onClearFilters: () => void;
  readonly onApplyJourney: (next: MapJourneyState, options?: { readonly replaceUrl?: boolean }) => void;
  readonly onResetAllStops: () => void;
}

export const MapPlaybackBar: React.FC<MapPlaybackBarProps> = ({
  playIconPath,
  stops,
  stopIds,
  stepIndex,
  playing,
  journey,
  selectedPersonId,
  selectedEraId,
  yearSpanLabel,
  metricLabel,
  onClearFilters,
  onApplyJourney,
  onResetAllStops,
}) => {
  const borderedPillClass = joinClasses(
    cx(controlStyles, 'pill-btn'),
    cx(canvasSurfaceStyles, 'map-bordered-btn')
  );
  const hasFilters = selectedPersonId !== 'all' || selectedEraId !== 'all';

  return (
    <div data-map-playback-bar="true" className={cx(mapStyles, 'map-overlay map-playback-bar')}>
      {stops.length === 0 && (
        <div className={cx(mapStyles, 'map-empty-notice')} role="status">
          No mapped stops match the active filter.
          {hasFilters && (
            <button type="button" className={borderedPillClass} onClick={onClearFilters}>
              Clear filters
            </button>
          )}
        </div>
      )}
      <div className={cx(mapStyles, 'map-playback-buttons')}>
        <button
          type="button"
          className={joinClasses(borderedPillClass, cx(mapStyles, 'map-play-btn'), playing ? 'active' : '')}
          aria-pressed={playing}
          disabled={stops.length === 0}
          onClick={() => {
            onApplyJourney(journeyPlayToggle(journey, [...stopIds]), { replaceUrl: true });
          }}
        >
          <svg
            viewBox="0 0 24 24"
            width="13"
            height="13"
            aria-hidden="true"
            focusable="false"
            className={cx(mapStyles, 'map-play-icon')}
          >
            <path d={playing ? PAUSE_ICON_PATH : playIconPath} fill="currentColor" />
          </svg>
          <span>{playing ? 'Pause' : 'Play Route'}</span>
        </button>
        <button
          type="button"
          className={borderedPillClass}
          disabled={stops.length === 0 || stepIndex === 0}
          onClick={() => {
            onApplyJourney(journeyPrev(journey, [...stopIds]));
          }}
        >
          ← Prev
        </button>
        <button
          type="button"
          className={borderedPillClass}
          disabled={stops.length === 0 || stepIndex >= stops.length - 1}
          onClick={() => {
            onApplyJourney(journeyNext(journey, [...stopIds]));
          }}
        >
          Next →
        </button>
        <ArchivalToggleButton
          pressed={stepIndex < 0}
          className={joinClasses(borderedPillClass, stepIndex < 0 ? 'active' : '')}
          onClick={() => {
            onResetAllStops();
            onApplyJourney(journeyReset(journey));
          }}
        >
          All ({stops.length})
        </ArchivalToggleButton>
      </div>

      <MapPlaybackSlider
        stops={stops}
        stopIds={stopIds}
        stepIndex={stepIndex}
        journey={journey}
        yearSpanLabel={yearSpanLabel}
        metricLabel={metricLabel}
        onApplyJourney={onApplyJourney}
      />
    </div>
  );
};
