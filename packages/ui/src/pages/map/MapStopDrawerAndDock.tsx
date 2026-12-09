import type { MapJourneyState, MigrationStop } from '@kinloom/core';
import type React from 'react';
import { memo } from 'react';
import { CanvasPanControls, type CanvasPanDirection } from '../../components/CanvasPanControls.js';
import canvasSurfaceStyles from '../../components/CanvasSurfacePrimitives.module.css';
import { StatusAnnouncer } from '../../components/StatusAnnouncer.js';
import { cx } from '../../lib/cx.js';
import controlStyles from '../../styles/Controls.module.css';
import mapStyles from '../MapPage.module.css';
import { MapPlaybackBar } from './MapPlaybackBar.js';
import { MapStopPopoverCard } from './MapStopPopoverCard.js';

/**
 * Optical Play triangle inside a 24×24 viewBox:
 * Width 12 shifted +2 units (+16.67% of width) rightward from [6..18] to [8..20]
 * so the triangle centroid (8 + 8 + 20) / 3 = 12 aligns with the circumcircle center.
 */
export const OPTICAL_PLAY_ICON_PATH = 'M8 5L20 12L8 19Z';

export interface MapZoomControlsProps {
  readonly onPan?: (direction: CanvasPanDirection) => void;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onFit: () => void;
}

export const MapZoomControls: React.FC<MapZoomControlsProps> = memo(
  ({ onPan, onZoomIn, onZoomOut, onFit }) => (
    <div
      role="group"
      aria-label="Map zoom controls"
      className={cx(canvasSurfaceStyles, 'map-overlay tree-controls map-zoom-controls')}
    >
      {onPan && <CanvasPanControls onPan={onPan} groupLabel="Map pan controls" />}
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
  )
);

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

function formatStopStatusAnnouncement(
  stop: MigrationStop,
  stageLabelMap: ReadonlyMap<string, string>
): string {
  const stageLabel = stageLabelMap.get(stop.lineageStage) ?? stop.lineageStage;
  return [stop.displayDate, stop.place.full_name, stageLabel].filter(Boolean).join(', ');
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
    const stopAnnouncement =
      selectedStop && !playing ? formatStopStatusAnnouncement(selectedStop, stageLabelMap) : '';

    return (
      <div ref={dockRef} className={cx(mapStyles, `map-bottom-dock${selectedStop ? ' has-stop' : ''}`)}>
        <StatusAnnouncer message={stopAnnouncement} />

        {selectedStop && (
          <MapStopPopoverCard
            cardRef={cardRef}
            selectedStop={selectedStop}
            cardSide={cardSide}
            drawerExpanded={drawerExpanded}
            stageColorMap={stageColorMap}
            stageLabelMap={stageLabelMap}
            onToggleDrawer={onToggleDrawer}
            onCloseStop={onCloseStop}
          />
        )}

        <MapPlaybackBar
          playIconPath={OPTICAL_PLAY_ICON_PATH}
          stops={stops}
          stopIds={stopIds}
          stepIndex={stepIndex}
          playing={playing}
          journey={journey}
          selectedPersonId={selectedPersonId}
          selectedEraId={selectedEraId}
          yearSpanLabel={yearSpanLabel}
          metricLabel={metricLabel}
          onClearFilters={onClearFilters}
          onApplyJourney={onApplyJourney}
          onResetAllStops={onResetAllStops}
        />
      </div>
    );
  }
);

MapStopDrawerAndDock.displayName = 'MapStopDrawerAndDock';
