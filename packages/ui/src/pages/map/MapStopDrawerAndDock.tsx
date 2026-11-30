import type { MapJourneyState, MigrationStop } from '@kinloom/core';
import { journeyNext, journeyPlayToggle, journeyPrev, journeyReset, journeyScrub } from '@kinloom/core';
import type React from 'react';
import { memo, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import canvasSurfaceStyles from '../../components/CanvasSurfacePrimitives.module.css';
import { cx, joinClasses } from '../../lib/cx.js';
import {
  computeRangeValueFromPointer,
  formatArchivalProse,
  formatGeographicCoordinates,
} from '../../lib/timeFormatting.js';
import { KINLOOM_COLOR_TOKENS } from '../../lib/tokens.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import mapStyles from '../MapPage.module.css';

/**
 * Optical Play triangle inside a 24×24 viewBox:
 * Width 12 shifted +2 units (+16.67% of width) rightward from [6..18] to [8..20]
 * so the triangle centroid (8 + 8 + 20) / 3 = 12 aligns with the circumcircle center.
 */
export const OPTICAL_PLAY_ICON_PATH = 'M8 5L20 12L8 19Z';
const PAUSE_ICON_PATH = 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z';

export interface MapZoomControlsProps {
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onFit: () => void;
}

export const MapZoomControls: React.FC<MapZoomControlsProps> = memo(({ onZoomIn, onZoomOut, onFit }) => (
  <div
    role="group"
    aria-label="Map zoom controls"
    className={cx(canvasSurfaceStyles, 'map-overlay tree-controls map-zoom-controls')}
  >
    <button
      type="button"
      className={cx(controlStyles, 'pill-btn')}
      aria-label="Zoom in map"
      onClick={onZoomIn}
    >
      +
    </button>
    <button
      type="button"
      className={cx(controlStyles, 'pill-btn')}
      aria-label="Zoom out map"
      onClick={onZoomOut}
    >
      −
    </button>
    <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onFit}>
      Fit
    </button>
  </div>
));

MapZoomControls.displayName = 'MapZoomControls';

export interface MapStopDrawerAndDockProps {
  readonly dockRef: React.RefObject<HTMLDivElement | null>;
  readonly cardRef: React.RefObject<HTMLDivElement | null>;
  readonly selectedStop: MigrationStop | null;
  readonly cardSide: 'left' | 'right';
  readonly drawerExpanded: boolean;
  readonly stops: readonly MigrationStop[];
  readonly stopIds: readonly string[];
  readonly stepIndex: number;
  readonly playing: boolean;
  readonly journey: MapJourneyState;
  readonly selectedPersonId: string;
  readonly selectedEraId: string;
  readonly yearSpanLabel: string;
  readonly metricLabel: string;
  readonly stageColorMap: ReadonlyMap<string, string>;
  readonly stageLabelMap: ReadonlyMap<string, string>;
  readonly onToggleDrawer: () => void;
  readonly onCloseStop: () => void;
  readonly onClearFilters: () => void;
  readonly onApplyJourney: (next: MapJourneyState, options?: { readonly replaceUrl?: boolean }) => void;
  readonly onResetAllStops: () => void;
}

export const MapStopDrawerAndDock: React.FC<MapStopDrawerAndDockProps> = memo(
  ({
    dockRef,
    cardRef,
    selectedStop,
    cardSide,
    drawerExpanded,
    stops,
    stopIds,
    stepIndex,
    playing,
    journey,
    selectedPersonId,
    selectedEraId,
    yearSpanLabel,
    metricLabel,
    stageColorMap,
    stageLabelMap,
    onToggleDrawer,
    onCloseStop,
    onClearFilters,
    onApplyJourney,
    onResetAllStops,
  }) => {
    const activePointerIdRef = useRef<number | null>(null);
    const sliderIndex = stepIndex < 0 ? Math.max(0, stops.length - 1) : stepIndex;
    const sliderStop = stops[sliderIndex];
    const sliderValueText = sliderStop
      ? `Stop ${sliderIndex + 1} of ${stops.length}: ${sliderStop.year}, ${sliderStop.place.name}`
      : 'No stops';
    const maxIndex = Math.max(0, stops.length - 1);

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
        if (typeof event.currentTarget.setPointerCapture === 'function') {
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // Synthetic test events may omit an active pointer entry
          }
        }
        scrubAtClientX(event.currentTarget, event.clientX);
      },
      [stops.length, scrubAtClientX]
    );

    const handleRangePointerMove = useCallback(
      (event: React.PointerEvent<HTMLInputElement>) => {
        if (activePointerIdRef.current !== event.pointerId) {
          return;
        }
        scrubAtClientX(event.currentTarget, event.clientX);
      },
      [scrubAtClientX]
    );

    const releasePointer = useCallback((event: React.PointerEvent<HTMLInputElement>) => {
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

    return (
      <div ref={dockRef} className={cx(mapStyles, `map-bottom-dock${selectedStop ? ' has-stop' : ''}`)}>
        {selectedStop && (
          <section
            ref={cardRef}
            className={joinClasses(
              cx(canvasSurfaceStyles, 'tree-popover'),
              cx(mapStyles, 'map-stop-popover'),
              'map-overlay',
              cardSide === 'left' ? ' is-left' : '',
              drawerExpanded ? ' is-expanded' : ''
            )}
            aria-label="Selected stop details"
            aria-live="polite"
          >
            <div className={cx(mapStyles, 'map-stop-header')}>
              <div className={cx(mapStyles, 'map-stop-meta')}>
                <span
                  className={cx(mapStyles, 'map-stop-eyebrow')}
                  style={{
                    color:
                      stageColorMap.get(selectedStop.lineageStage) ?? KINLOOM_COLOR_TOKENS.archivalIndigo,
                  }}
                >
                  <span>{selectedStop.displayDate}</span>
                  <span className={cx(mapStyles, 'map-stop-stage')}>
                    {(
                      stageLabelMap.get(selectedStop.lineageStage) ?? selectedStop.lineageStage
                    ).toUpperCase()}
                  </span>
                </span>
                <h2 className={cx(mapStyles, 'map-stop-title')}>{selectedStop.place.full_name}</h2>
              </div>
              <div className={cx(mapStyles, 'map-stop-header-actions')}>
                <button
                  type="button"
                  className={joinClasses(
                    cx(controlStyles, 'pill-btn'),
                    cx(canvasSurfaceStyles, 'map-bordered-btn'),
                    cx(mapStyles, 'map-drawer-toggle')
                  )}
                  aria-expanded={drawerExpanded}
                  onClick={onToggleDrawer}
                >
                  {drawerExpanded ? 'Hide ▾' : 'Details ▴'}
                </button>
                <button
                  type="button"
                  className={joinClasses(
                    cx(controlStyles, 'pill-btn'),
                    cx(canvasSurfaceStyles, 'map-bordered-btn'),
                    cx(mapStyles, 'map-close-btn')
                  )}
                  onClick={onCloseStop}
                  aria-label="Close stop details"
                >
                  ✕
                </button>
              </div>
            </div>

            <div className={'map-stop-details'}>
              <p className={cx(mapStyles, 'map-stop-summary')}>{formatArchivalProse(selectedStop.title)}</p>
              <div className={cx(mapStyles, 'map-stop-coords')} translate="no">
                {formatGeographicCoordinates(selectedStop.place.lat, selectedStop.place.lng, 'dms')} ·{' '}
                {formatGeographicCoordinates(selectedStop.place.lat, selectedStop.place.lng, 'decimal')}
              </div>
              <div className={cx(mapStyles, 'map-stop-links')}>
                <Link
                  to={`/place/${selectedStop.place.slug}`}
                  className={joinClasses(
                    cx(controlStyles, 'pill-btn active'),
                    cx(canvasSurfaceStyles, 'map-bordered-btn'),
                    cx(mapStyles, 'map-stop-link')
                  )}
                >
                  {KINLOOM_VOCABULARY.map.placeProfileCta}
                </Link>
                {selectedStop.personSlugs.slice(0, 2).map((personSlug, index) => (
                  <Link
                    key={personSlug}
                    to={`/person/${personSlug}?event=${selectedStop.eventId}`}
                    className={joinClasses(
                      cx(controlStyles, 'pill-btn'),
                      cx(canvasSurfaceStyles, 'map-bordered-btn'),
                      cx(mapStyles, 'map-stop-link')
                    )}
                  >
                    {selectedStop.personNames[index]} →
                  </Link>
                ))}
              </div>
            </div>
          </section>
        )}

        <div data-map-playback-bar="true" className={cx(mapStyles, 'map-overlay map-playback-bar')}>
          {stops.length === 0 ? (
            <div className={cx(mapStyles, 'map-empty-notice')} role="status">
              No geocoded stops match the active filter.
              {(selectedPersonId !== 'all' || selectedEraId !== 'all') && (
                <button
                  type="button"
                  className={joinClasses(
                    cx(controlStyles, 'pill-btn'),
                    cx(canvasSurfaceStyles, 'map-bordered-btn')
                  )}
                  onClick={onClearFilters}
                >
                  Clear filters
                </button>
              )}
            </div>
          ) : null}
          <div className={cx(mapStyles, 'map-playback-buttons')}>
            <button
              type="button"
              className={joinClasses(
                cx(controlStyles, 'pill-btn'),
                cx(canvasSurfaceStyles, 'map-bordered-btn'),
                cx(mapStyles, 'map-play-btn'),
                playing ? 'active' : ''
              )}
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
                <path d={playing ? PAUSE_ICON_PATH : OPTICAL_PLAY_ICON_PATH} fill="currentColor" />
              </svg>
              <span>{playing ? 'Pause' : 'Play Route'}</span>
            </button>
            <button
              type="button"
              className={joinClasses(
                cx(controlStyles, 'pill-btn'),
                cx(canvasSurfaceStyles, 'map-bordered-btn')
              )}
              disabled={stops.length === 0 || stepIndex === 0}
              onClick={() => {
                onApplyJourney(journeyPrev(journey, [...stopIds]));
              }}
            >
              ← Prev
            </button>
            <button
              type="button"
              className={joinClasses(
                cx(controlStyles, 'pill-btn'),
                cx(canvasSurfaceStyles, 'map-bordered-btn')
              )}
              disabled={stops.length === 0 || stepIndex >= stops.length - 1}
              onClick={() => {
                onApplyJourney(journeyNext(journey, [...stopIds]));
              }}
            >
              Next →
            </button>
            <button
              type="button"
              className={joinClasses(
                cx(controlStyles, 'pill-btn'),
                cx(canvasSurfaceStyles, 'map-bordered-btn'),
                stepIndex < 0 ? 'active' : ''
              )}
              onClick={() => {
                onResetAllStops();
                onApplyJourney(journeyReset(journey));
              }}
            >
              All ({stops.length})
            </button>
          </div>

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
        </div>
      </div>
    );
  }
);

MapStopDrawerAndDock.displayName = 'MapStopDrawerAndDock';
