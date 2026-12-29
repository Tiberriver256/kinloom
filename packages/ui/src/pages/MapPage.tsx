// Side-effect CSS import: the standard Vite pattern for loading library styles.
import 'maplibre-gl/dist/maplibre-gl.css';
import type { LineageRouteMode, Person } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import canvasSurfaceStyles from '../components/CanvasSurfacePrimitives.module.css';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { StatusAnnouncer, useStatusAnnouncement } from '../components/StatusAnnouncer.js';
import { cx, joinClasses } from '../lib/cx.js';
import { formatCountWithUnit, formatUsNumber, formatYearSpan } from '../lib/timeFormatting.js';
import { KINLOOM_VOCABULARY, normalizeFamilyPrefix } from '../lib/vocabulary.js';
import controlStyles from '../styles/Controls.module.css';
import mapStyles from './MapPage.module.css';
import { MapEmptyCanvasOverlay, MapErrorShell, MapLoadingShell } from './map/MapStatusShells.js';
import { MapStopDrawerAndDock, MapZoomControls } from './map/MapStopDrawerAndDock.js';
import { MapToolbar } from './map/MapToolbar.js';
import {
  buildFamilyOverlay,
  computeDefaultMapBounds,
  type HistoricalMapStatus,
  type MapBasemapStyle,
} from './map/mapOverlayData.js';
import { useMapJourneyState } from './map/useMapJourneyState.js';
import { useMigrationMapController } from './map/useMigrationMapController.js';

function formatMapFilterAnnouncement(params: {
  readonly selectedPersonId: string;
  readonly selectedEraId: string;
  readonly stopsCount: number;
  readonly selectablePeople: readonly Person[];
  readonly stageLabelMap: ReadonlyMap<string, string>;
}): string {
  const { selectedPersonId, selectedEraId, stopsCount, selectablePeople, stageLabelMap } = params;
  if (selectedPersonId === 'all' && selectedEraId === 'all') {
    return `Filters cleared. Showing ${formatCountWithUnit(stopsCount, 'mapped stop')}.`;
  }
  if (stopsCount === 0) {
    return 'No mapped stops match the active filter.';
  }
  const parts: string[] = [];
  if (selectedPersonId !== 'all') {
    const person = selectablePeople.find((p) => p.id === selectedPersonId);
    parts.push(person ? person.full_name : 'selected person');
  }
  if (selectedEraId !== 'all') {
    parts.push(stageLabelMap.get(selectedEraId) ?? selectedEraId);
  }
  return `Filtered to ${parts.join(', ')}: ${formatCountWithUnit(stopsCount, 'mapped stop')}.`;
}

function useMapStatusAnnouncement(params: {
  readonly ready: boolean;
  readonly playing: boolean;
  readonly routeMode: LineageRouteMode;
  readonly basemapStyle: MapBasemapStyle;
  readonly selectedPersonId: string;
  readonly selectedEraId: string;
  readonly stopsCount: number;
  readonly selectablePeople: readonly Person[];
  readonly stageLabelMap: ReadonlyMap<string, string>;
}): { readonly mapAnnouncement: string; readonly announceResetAllStops: () => void } {
  const {
    ready,
    playing,
    routeMode,
    basemapStyle,
    selectedPersonId,
    selectedEraId,
    stopsCount,
    selectablePeople,
    stageLabelMap,
  } = params;
  const { message: mapAnnouncement, announce } = useStatusAnnouncement();
  const prevStateRef = useRef<{
    readonly routeMode: LineageRouteMode;
    readonly basemapStyle: MapBasemapStyle;
    readonly selectedPersonId: string;
    readonly selectedEraId: string;
  } | null>(null);

  useEffect(() => {
    if (!ready) {
      return;
    }
    const prev = prevStateRef.current;
    prevStateRef.current = { routeMode, basemapStyle, selectedPersonId, selectedEraId };
    if (!prev || playing) {
      return;
    }
    if (prev.basemapStyle !== basemapStyle) {
      announce(
        basemapStyle === 'historical'
          ? 'Historical borders enabled (OpenHistoricalMap).'
          : 'Modern archival basemap enabled.'
      );
      return;
    }
    if (prev.routeMode !== routeMode) {
      const modeLabel =
        routeMode === 'per-person'
          ? KINLOOM_VOCABULARY.map.byPersonMode
          : KINLOOM_VOCABULARY.map.chronologicalMode;
      announce(`Route mode: ${modeLabel}.`);
      return;
    }
    if (prev.selectedPersonId !== selectedPersonId || prev.selectedEraId !== selectedEraId) {
      announce(
        formatMapFilterAnnouncement({
          selectedPersonId,
          selectedEraId,
          stopsCount,
          selectablePeople,
          stageLabelMap,
        })
      );
    }
  }, [
    ready,
    playing,
    routeMode,
    basemapStyle,
    selectedPersonId,
    selectedEraId,
    stopsCount,
    selectablePeople,
    stageLabelMap,
    announce,
  ]);

  const announceResetAllStops = useCallback((): void => {
    if (!playing) {
      announce(`Showing all ${formatCountWithUnit(stopsCount, 'mapped stop')}.`);
    }
  }, [playing, stopsCount, announce]);

  return { mapAnnouncement, announceResetAllStops };
}

function resolveCanvasBasemapMode(status: HistoricalMapStatus): 'modern' | 'pending' | 'ready' | 'offline' {
  return status.kind === 'failed' || status.kind === 'retrying' ? 'offline' : status.kind;
}

function shouldShowRetryHistoricalButton(
  basemapStyle: MapBasemapStyle,
  status: HistoricalMapStatus
): boolean {
  return basemapStyle === 'historical' && status.kind === 'failed';
}

export const MapPage: React.FC = () => {
  const state = useMapJourneyState();
  const { siteConfig, bundle, placesBySlug, capabilities, loading, error, onboarding } = state;

  const overlay = useMemo(
    () =>
      buildFamilyOverlay({
        stops: state.stops,
        visibleStops: state.visibleStops,
        segments: state.segments,
        allSegments: state.allSegments,
        stepIndex: state.stepIndex,
        selectedStopId: state.selectedStop?.id ?? null,
        personFilter: state.selectedPersonId,
        stageColors: state.stageColorMap,
      }),
    [
      state.stops,
      state.visibleStops,
      state.segments,
      state.allSegments,
      state.stepIndex,
      state.selectedStop?.id,
      state.selectedPersonId,
      state.stageColorMap,
    ]
  );

  const defaultBounds = useMemo(
    () => computeDefaultMapBounds(state.allStopsForPerson, siteConfig.mapDefaults),
    [state.allStopsForPerson, siteConfig.mapDefaults]
  );

  const controller = useMigrationMapController({
    loading,
    bundle,
    siteConfig,
    placesBySlug,
    searchParams: state.searchParams,
    allStopsForPerson: state.allStopsForPerson,
    stops: state.stops,
    stopIds: state.stopIds,
    selectedPersonId: state.selectedPersonId,
    selectedEraId: state.selectedEraId,
    selectedStop: state.selectedStop,
    selectedStopId: state.selectedStopId,
    stepIndex: state.stepIndex,
    playing: state.playing,
    drawerExpanded: state.drawerExpanded,
    overlay,
    defaultBounds,
    setSelectedPersonId: state.setSelectedPersonId,
    setSelectedStopId: state.setSelectedStopId,
    setPlaying: state.setPlaying,
    setStepIndex: state.setStepIndex,
    setDrawerExpanded: state.setDrawerExpanded,
    applyJourney: state.applyJourney,
    onCanvasSelectStop: state.handleCanvasSelectStop,
  });

  const totalMiles = useMemo(
    () => state.segments.reduce((sum, segment) => sum + segment.distanceMiles, 0),
    [state.segments]
  );
  const yearSpanLabel =
    state.visibleStops.length > 0
      ? formatYearSpan(state.visibleStops[0]?.year, state.visibleStops.at(-1)?.year, '—')
      : '—';
  const metricLabel = state.usePerPersonSegments
    ? formatCountWithUnit(state.visibleStops.length, 'stop')
    : `${formatUsNumber(totalMiles)}\u00A0mi`;
  const familyPrefix = normalizeFamilyPrefix(siteConfig.site.familyName);
  const pageHeading = familyPrefix
    ? `${familyPrefix} ${KINLOOM_VOCABULARY.map.title}`
    : KINLOOM_VOCABULARY.map.title;
  const basemapMode = resolveCanvasBasemapMode(controller.historicalMap);
  const showRetryHistorical = shouldShowRetryHistoricalButton(
    controller.basemapStyle,
    controller.historicalMap
  );
  const isEmptyAllPeople = state.allStopsForPerson.length === 0 && state.selectedPersonId === 'all';
  const drawerExpandedAttr = state.drawerExpanded && state.selectedStop ? 'true' : undefined;

  const { mapAnnouncement, announceResetAllStops } = useMapStatusAnnouncement({
    ready: !loading && Boolean(bundle),
    playing: state.playing,
    routeMode: state.routeMode,
    basemapStyle: controller.basemapStyle,
    selectedPersonId: state.selectedPersonId,
    selectedEraId: state.selectedEraId,
    stopsCount: state.stops.length,
    selectablePeople: state.selectablePeople,
    stageLabelMap: state.stageLabelMap,
  });

  const handleToggleDrawer = useCallback(() => {
    state.setDrawerExpanded((open) => !open);
  }, [state.setDrawerExpanded]);

  const handleResetAllStops = useCallback(() => {
    state.setDrawerExpanded(false);
    announceResetAllStops();
  }, [state.setDrawerExpanded, announceResetAllStops]);

  if (error) {
    return <MapErrorShell pageHeading={pageHeading} error={error} />;
  }
  if (loading || !bundle) {
    return <MapLoadingShell pageHeading={pageHeading} />;
  }

  return (
    <div className={cx(mapStyles, 'map-shell')}>
      <ExplorerTopBar canvasChromeCollapsible />
      <main
        id="main-content"
        className={joinClasses(cx(canvasSurfaceStyles, 'tree-page'), cx(mapStyles, 'map-page'))}
        data-drawer-expanded={drawerExpandedAttr}
      >
        <h1 className={cx(canvasSurfaceStyles, 'canvas-sr-heading')}>{pageHeading}</h1>
        <StatusAnnouncer message={mapAnnouncement} />
        <div
          ref={controller.mapHostRef}
          className={'map-canvas'}
          data-basemap-mode={basemapMode}
          style={{ position: 'absolute', inset: 0 }}
        />

        {showRetryHistorical && (
          <button
            type="button"
            className={joinClasses(cx(controlStyles, 'pill-btn'), cx(mapStyles, 'map-retry-basemap-btn'))}
            onClick={controller.retryHistoricalMap}
          >
            Retry historical map
          </button>
        )}

        {isEmptyAllPeople && <MapEmptyCanvasOverlay canEdit={capabilities.canEdit} onboarding={onboarding} />}

        <MapToolbar
          toolbarRef={controller.toolbarRef}
          pageHeading={pageHeading}
          selectablePeople={state.selectablePeople}
          selectedPersonId={state.selectedPersonId}
          selectedEraId={state.selectedEraId}
          routeMode={state.routeMode}
          basemapStyle={controller.basemapStyle}
          historicalMapStatus={controller.historicalMap}
          allStopsCount={state.allStopsForPerson.length}
          migrationEras={state.migrationEras}
          eraStopCounts={state.eraStopCounts}
          stageColorMap={state.stageColorMap}
          onSelectPersonId={state.handleSelectPersonId}
          onSelectEraId={state.handleSelectEraId}
          onSetRouteMode={state.handleSetRouteMode}
          onSetBasemapStyle={controller.setBasemapStyle}
          onClearFilters={state.handleClearFilters}
        />

        <MapStopDrawerAndDock
          dockRef={controller.dockRef}
          cardRef={controller.cardRef}
          selectedStop={state.selectedStop}
          cardSide={controller.cardSide}
          drawerExpanded={state.drawerExpanded}
          stops={state.stops}
          stopIds={state.stopIds}
          stepIndex={state.stepIndex}
          playing={state.playing}
          journey={state.journey}
          selectedPersonId={state.selectedPersonId}
          selectedEraId={state.selectedEraId}
          yearSpanLabel={yearSpanLabel}
          metricLabel={metricLabel}
          stageColorMap={state.stageColorMap}
          stageLabelMap={state.stageLabelMap}
          onToggleDrawer={handleToggleDrawer}
          onCloseStop={state.handleCloseStop}
          onClearFilters={state.handleClearFilters}
          onApplyJourney={state.applyJourney}
          onResetAllStops={handleResetAllStops}
        />

        <MapZoomControls
          onPan={controller.handlePan}
          onZoomIn={controller.handleZoomIn}
          onZoomOut={controller.handleZoomOut}
          onFit={controller.handleFitClick}
        />
      </main>
    </div>
  );
};
