// Side-effect CSS import: the standard Vite pattern for loading library styles.
import 'maplibre-gl/dist/maplibre-gl.css';
import type { LineageRouteMode, MapJourneyState, MigrationEraConfig } from '@kinloom/core';
import {
  buildMigrationSegments,
  buildMigrationStops,
  buildPerPersonMigrationSegments,
  DEFAULT_MIGRATION_ERAS,
  journeyReset,
} from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import statusShellStyles from '../components/ArchiveStatusShell.module.css';
import { EmptyStateNotice } from '../components/Atoms.js';
import canvasSurfaceStyles from '../components/CanvasSurfacePrimitives.module.css';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useOptionalOnboarding } from '../context/OnboardingContext.js';
import { useThemePreference } from '../hooks/useThemePreference.js';
import { cx, joinClasses } from '../lib/cx.js';
import { formatCountWithUnit, formatYearSpan } from '../lib/timeFormatting.js';
import { getResolvedThemeColorTokens } from '../lib/tokens.js';
import { KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import controlStyles from '../styles/Controls.module.css';
import layoutStyles from '../styles/Layout.module.css';
import mapStyles from './MapPage.module.css';
import { MapStopDrawerAndDock, MapZoomControls } from './map/MapStopDrawerAndDock.js';
import { MapToolbar } from './map/MapToolbar.js';
import {
  buildFamilyOverlay,
  buildMapSearchParams,
  computeDefaultMapBounds,
  parseMapSearchParams,
} from './map/mapOverlayData.js';
import { useMigrationMapController } from './map/useMigrationMapController.js';

export const MapPage: React.FC = () => {
  const { siteConfig, bundle, peopleById, placesById, placesBySlug, capabilities, loading, error } =
    useArchiveData();
  const onboarding = useOptionalOnboarding();
  const { isDark } = useThemePreference();
  const [searchParams, setSearchParams] = useSearchParams();

  const [selectedPersonId, setSelectedPersonId] = useState<string>('all');
  const [selectedEraId, setSelectedEraId] = useState<string>('all');
  const [routeMode, setRouteMode] = useState<LineageRouteMode>('per-person');
  const [drawerExpanded, setDrawerExpanded] = useState<boolean>(false);
  const [stepIndex, setStepIndex] = useState<number>(-1);
  const [playing, setPlaying] = useState<boolean>(false);
  const [selectedStopId, setSelectedStopId] = useState<string | null>(null);
  const lastWrittenSearchRef = useRef<string | null>(null);

  const migrationEras = useMemo<readonly MigrationEraConfig[]>(
    () => (siteConfig.migrationEras.length > 0 ? siteConfig.migrationEras : DEFAULT_MIGRATION_ERAS),
    [siteConfig.migrationEras]
  );

  const validEraIds = useMemo(() => new Set(migrationEras.map((era) => era.id)), [migrationEras]);

  const stageColorMap = useMemo(() => {
    const eraPalette = getResolvedThemeColorTokens(isDark).eraPalette;
    const map = new Map<string, string>();
    migrationEras.forEach((era, idx) => {
      map.set(era.id, !isDark && era.color ? era.color : (eraPalette[idx % eraPalette.length] ?? '#666'));
    });
    return map;
  }, [migrationEras, isDark]);

  const stageLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const era of migrationEras) {
      map.set(era.id, era.label);
    }
    return map;
  }, [migrationEras]);

  const selectablePeople = useMemo(() => {
    if (!bundle) {
      return [];
    }
    return bundle.people
      .filter((person) => !person.is_living || person.full_name !== 'Living')
      .filter((person) => (person.event_count || 0) >= 2)
      .toSorted(
        (a, b) => (b.event_count || 0) - (a.event_count || 0) || a.full_name.localeCompare(b.full_name)
      );
  }, [bundle]);

  const resolvePersonParamValue = useCallback(
    (personId: string): string => {
      if (personId === 'all') {
        return 'all';
      }
      const person = peopleById.get(personId);
      return person?.slug || personId;
    },
    [peopleById]
  );

  const syncUrlParams = useCallback(
    (
      nextState: {
        readonly personId: string;
        readonly eraId: string;
        readonly stopId: string | null;
        readonly year: number | null;
        readonly mode: LineageRouteMode;
      },
      replace = false
    ) => {
      const nextParams = buildMapSearchParams({
        personSlugOrId: resolvePersonParamValue(nextState.personId),
        eraId: nextState.eraId,
        stopId: nextState.stopId,
        year: nextState.year,
        mode: nextState.mode,
      });
      const serialized = nextParams.toString();
      lastWrittenSearchRef.current = serialized;
      if (serialized !== searchParams.toString()) {
        setSearchParams(nextParams, { replace });
      }
    },
    [resolvePersonParamValue, searchParams, setSearchParams]
  );

  // Sync external URL changes (initial load, deep links from /places or /place/:slug, and Back/Forward)
  useEffect(() => {
    if (!bundle) {
      return;
    }
    const currentSearch = searchParams.toString();
    if (lastWrittenSearchRef.current === currentSearch) {
      return;
    }
    lastWrittenSearchRef.current = currentSearch;

    const parsed = parseMapSearchParams(searchParams);
    let nextPersonId = 'all';
    if (parsed.person) {
      const matchPerson = bundle.people.find(
        (p) =>
          (p.slug === parsed.person || p.id === parsed.person) && (!p.is_living || p.full_name !== 'Living')
      );
      if (matchPerson) {
        nextPersonId = matchPerson.id;
      }
    }

    const nextEraId = parsed.era && validEraIds.has(parsed.era) ? parsed.era : 'all';
    const nextMode: LineageRouteMode = parsed.mode;

    const personStops = buildMigrationStops(bundle, placesById, peopleById, {
      personIdFilter: nextPersonId === 'all' ? null : nextPersonId,
      migrationEras,
    });
    const scopedStops =
      nextEraId === 'all' ? personStops : personStops.filter((s) => s.lineageStage === nextEraId);

    let nextStopId: string | null = null;
    let nextStepIndex = -1;

    if (parsed.stop) {
      const stopIdx = scopedStops.findIndex((s) => s.id === parsed.stop);
      if (stopIdx >= 0) {
        nextStopId = scopedStops[stopIdx]?.id ?? null;
        if (parsed.year !== null) {
          nextStepIndex = stopIdx;
        }
      }
    } else if (parsed.year !== null && scopedStops.length > 0) {
      let bestIdx = 0;
      for (const [idx, s] of scopedStops.entries()) {
        if (s.year <= parsed.year) {
          bestIdx = idx;
        }
      }
      nextStepIndex = bestIdx;
      nextStopId = scopedStops[bestIdx]?.id ?? null;
    } else if (parsed.place) {
      const targetPlace = placesBySlug.get(parsed.place);
      if (targetPlace) {
        const match = scopedStops.find((s) => s.place.id === targetPlace.id);
        nextStopId = match?.id ?? null;
      }
    } else if (nextPersonId !== 'all' || nextEraId !== 'all') {
      nextStopId = scopedStops[0]?.id ?? null;
    }

    setPlaying(false);
    setDrawerExpanded(false);
    setSelectedPersonId(nextPersonId);
    setSelectedEraId(nextEraId);
    setRouteMode(nextMode);
    setStepIndex(nextStepIndex);
    setSelectedStopId(nextStopId);
  }, [bundle, searchParams, validEraIds, placesById, peopleById, placesBySlug, migrationEras]);

  const allStopsForPerson = useMemo(() => {
    if (!bundle) {
      return [];
    }
    return buildMigrationStops(bundle, placesById, peopleById, {
      personIdFilter: selectedPersonId === 'all' ? null : selectedPersonId,
      migrationEras,
    });
  }, [bundle, placesById, peopleById, selectedPersonId, migrationEras]);

  const stops = useMemo(() => {
    if (selectedEraId === 'all') {
      return allStopsForPerson;
    }
    return allStopsForPerson.filter((stop) => stop.lineageStage === selectedEraId);
  }, [allStopsForPerson, selectedEraId]);

  const eraStopCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const stop of allStopsForPerson) {
      counts.set(stop.lineageStage, (counts.get(stop.lineageStage) ?? 0) + 1);
    }
    return counts;
  }, [allStopsForPerson]);

  const visibleStops = useMemo(() => {
    if (stepIndex < 0 || stepIndex >= stops.length) {
      return stops;
    }
    return stops.slice(0, stepIndex + 1);
  }, [stops, stepIndex]);

  const usePerPersonSegments = selectedPersonId === 'all' && routeMode === 'per-person';

  const allSegments = useMemo(
    () =>
      usePerPersonSegments ? buildPerPersonMigrationSegments(stops, 18) : buildMigrationSegments(stops, 18),
    [stops, usePerPersonSegments]
  );

  const segments = useMemo(
    () =>
      usePerPersonSegments
        ? buildPerPersonMigrationSegments(visibleStops, 18)
        : buildMigrationSegments(visibleStops, 18),
    [visibleStops, usePerPersonSegments]
  );

  const selectedStop = selectedStopId ? (stops.find((stop) => stop.id === selectedStopId) ?? null) : null;
  const stopIds = useMemo(() => stops.map((stop) => stop.id), [stops]);
  const journey: MapJourneyState = { stepIndex, playing, selectedStopId };

  const handleSelectPersonId = useCallback(
    (nextPersonId: string) => {
      const nextPersonStops = bundle
        ? buildMigrationStops(bundle, placesById, peopleById, {
            personIdFilter: nextPersonId === 'all' ? null : nextPersonId,
            migrationEras,
          })
        : [];
      const nextScoped =
        selectedEraId === 'all'
          ? nextPersonStops
          : nextPersonStops.filter((s) => s.lineageStage === selectedEraId);
      const nextStopId =
        nextPersonId === 'all' && selectedEraId === 'all' ? null : (nextScoped[0]?.id ?? null);
      setPlaying(false);
      setStepIndex(-1);
      setDrawerExpanded(false);
      setSelectedPersonId(nextPersonId);
      setSelectedStopId(nextStopId);
      syncUrlParams(
        {
          personId: nextPersonId,
          eraId: selectedEraId,
          stopId: nextStopId,
          year: null,
          mode: routeMode,
        },
        false
      );
    },
    [bundle, placesById, peopleById, migrationEras, selectedEraId, routeMode, syncUrlParams]
  );

  const handleSelectEraId = useCallback(
    (nextEraId: string) => {
      const nextScoped =
        nextEraId === 'all'
          ? allStopsForPerson
          : allStopsForPerson.filter((s) => s.lineageStage === nextEraId);
      const nextStopId =
        selectedPersonId === 'all' && nextEraId === 'all' ? null : (nextScoped[0]?.id ?? null);
      setPlaying(false);
      setStepIndex(-1);
      setDrawerExpanded(false);
      setSelectedEraId(nextEraId);
      setSelectedStopId(nextStopId);
      syncUrlParams(
        {
          personId: selectedPersonId,
          eraId: nextEraId,
          stopId: nextStopId,
          year: null,
          mode: routeMode,
        },
        false
      );
    },
    [allStopsForPerson, selectedPersonId, routeMode, syncUrlParams]
  );

  const handleSetRouteMode = useCallback(
    (nextMode: LineageRouteMode) => {
      setRouteMode(nextMode);
      const activeYear = stepIndex >= 0 ? (stops[stepIndex]?.year ?? null) : null;
      syncUrlParams(
        {
          personId: selectedPersonId,
          eraId: selectedEraId,
          stopId: selectedStopId,
          year: activeYear,
          mode: nextMode,
        },
        false
      );
    },
    [stepIndex, stops, selectedPersonId, selectedEraId, selectedStopId, syncUrlParams]
  );

  const handleCanvasSelectStop = useCallback(
    (nextStopId: string | null) => {
      setSelectedStopId(nextStopId);
      if (nextStopId !== null) {
        onboarding?.recordSignal('map_or_time_interact');
      }
      const activeYear = stepIndex >= 0 ? (stops[stepIndex]?.year ?? null) : null;
      syncUrlParams(
        {
          personId: selectedPersonId,
          eraId: selectedEraId,
          stopId: nextStopId,
          year: activeYear,
          mode: routeMode,
        },
        false
      );
    },
    [onboarding, stepIndex, stops, selectedPersonId, selectedEraId, routeMode, syncUrlParams]
  );

  const applyJourney = useCallback(
    (next: MapJourneyState, options?: { readonly replaceUrl?: boolean }) => {
      setStepIndex(next.stepIndex);
      setPlaying(next.playing);
      setSelectedStopId(next.selectedStopId);
      if (next.playing || next.stepIndex >= 0 || next.selectedStopId !== null) {
        onboarding?.recordSignal('map_or_time_interact');
      }
      const nextYear = next.stepIndex >= 0 ? (stops[next.stepIndex]?.year ?? null) : null;
      syncUrlParams(
        {
          personId: selectedPersonId,
          eraId: selectedEraId,
          stopId: next.selectedStopId,
          year: nextYear,
          mode: routeMode,
        },
        options?.replaceUrl ?? next.playing
      );
    },
    [onboarding, stops, selectedPersonId, selectedEraId, routeMode, syncUrlParams]
  );

  const handleClearFilters = useCallback(() => {
    setPlaying(false);
    setStepIndex(-1);
    setDrawerExpanded(false);
    setSelectedPersonId('all');
    setSelectedEraId('all');
    setSelectedStopId(null);
    syncUrlParams(
      {
        personId: 'all',
        eraId: 'all',
        stopId: null,
        year: null,
        mode: routeMode,
      },
      false
    );
  }, [routeMode, syncUrlParams]);

  const overlay = useMemo(
    () =>
      buildFamilyOverlay({
        stops,
        visibleStops,
        segments,
        allSegments,
        stepIndex,
        selectedStopId: selectedStop?.id ?? null,
        personFilter: selectedPersonId,
        stageColors: stageColorMap,
      }),
    [stops, visibleStops, segments, allSegments, stepIndex, selectedStop?.id, selectedPersonId, stageColorMap]
  );

  const defaultBounds = useMemo(
    () => computeDefaultMapBounds(allStopsForPerson, siteConfig.mapDefaults),
    [allStopsForPerson, siteConfig.mapDefaults]
  );

  const controller = useMigrationMapController({
    loading,
    bundle,
    siteConfig,
    placesBySlug,
    searchParams,
    allStopsForPerson,
    stops,
    stopIds,
    selectedPersonId,
    selectedEraId,
    selectedStop,
    selectedStopId,
    stepIndex,
    playing,
    drawerExpanded,
    overlay,
    defaultBounds,
    setSelectedPersonId,
    setSelectedStopId,
    setPlaying,
    setStepIndex,
    setDrawerExpanded,
    applyJourney,
    onCanvasSelectStop: handleCanvasSelectStop,
  });

  const totalMiles = useMemo(
    () => segments.reduce((sum, segment) => sum + segment.distanceMiles, 0),
    [segments]
  );

  const yearSpanLabel =
    visibleStops.length > 0 ? formatYearSpan(visibleStops[0]?.year, visibleStops.at(-1)?.year, '—') : '—';
  const metricLabel = usePerPersonSegments
    ? formatCountWithUnit(visibleStops.length, 'stop')
    : `${totalMiles.toLocaleString('en-US')}\u00A0mi`;

  const pageHeading = siteConfig.site.familyName
    ? `${siteConfig.site.familyName} ${KINLOOM_VOCABULARY.map.title}`
    : KINLOOM_VOCABULARY.map.title;

  if (error) {
    return (
      <div className={cx(mapStyles, 'map-shell')}>
        <ExplorerTopBar />
        <main id="main-content" className={cx(layoutStyles, 'index-page')}>
          <h1 className={cx(canvasSurfaceStyles, 'canvas-sr-heading')}>{pageHeading}</h1>
          <div className={cx(statusShellStyles, 'archive-error-box')} role="alert">
            <h2>Unable to load migration map</h2>
            <p>{error}</p>
            <button
              type="button"
              className={cx(controlStyles, 'pill-btn active')}
              onClick={() => {
                window.location.reload();
              }}
            >
              Reload archive
            </button>
          </div>
        </main>
      </div>
    );
  }

  if (loading || !bundle) {
    return (
      <div className={cx(mapStyles, 'map-shell')}>
        <ExplorerTopBar />
        <main id="main-content" className={cx(layoutStyles, 'index-page')}>
          <h1 className={cx(canvasSurfaceStyles, 'canvas-sr-heading')}>{pageHeading}</h1>
          <output className={cx(statusShellStyles, 'archive-loading-shell')} aria-live="polite">
            <span className={cx(statusShellStyles, 'archive-loading-spinner')} aria-hidden="true" />
            <span>{KINLOOM_VOCABULARY.map.loading}</span>
          </output>
        </main>
      </div>
    );
  }

  return (
    <div className={cx(mapStyles, 'map-shell')}>
      <ExplorerTopBar canvasChromeCollapsible />
      <main
        id="main-content"
        className={joinClasses(cx(canvasSurfaceStyles, 'tree-page'), cx(mapStyles, 'map-page'))}
        data-drawer-expanded={drawerExpanded && selectedStop ? 'true' : undefined}
      >
        <h1 className={cx(canvasSurfaceStyles, 'canvas-sr-heading')}>{pageHeading}</h1>
        <div
          ref={controller.mapHostRef}
          className={'map-canvas'}
          data-basemap-mode={
            controller.historicalMap.kind === 'failed' ? 'offline' : controller.historicalMap.kind
          }
          style={{ position: 'absolute', inset: 0 }}
        />

        {allStopsForPerson.length === 0 && selectedPersonId === 'all' && (
          <div className={cx(mapStyles, 'map-empty-canvas-overlay')}>
            <EmptyStateNotice
              eyebrow="Migration Map"
              title="No mapped locations yet"
              body="Places with coordinates linked to dated events generate migration routes automatically."
              action={
                capabilities.canEdit ? (
                  <Link to="/places" className={cx(controlStyles, 'pill-btn active')}>
                    Add a place or event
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
                    Open Map guide
                  </button>
                ) : undefined
              }
            />
          </div>
        )}

        <MapToolbar
          toolbarRef={controller.toolbarRef}
          selectablePeople={selectablePeople}
          selectedPersonId={selectedPersonId}
          selectedEraId={selectedEraId}
          routeMode={routeMode}
          allStopsCount={allStopsForPerson.length}
          migrationEras={migrationEras}
          eraStopCounts={eraStopCounts}
          stageColorMap={stageColorMap}
          onSelectPersonId={handleSelectPersonId}
          onSelectEraId={handleSelectEraId}
          onSetRouteMode={handleSetRouteMode}
          onClearFilters={handleClearFilters}
        />

        <MapStopDrawerAndDock
          dockRef={controller.dockRef}
          cardRef={controller.cardRef}
          selectedStop={selectedStop}
          cardSide={controller.cardSide}
          drawerExpanded={drawerExpanded}
          stops={stops}
          stopIds={stopIds}
          stepIndex={stepIndex}
          playing={playing}
          journey={journey}
          selectedPersonId={selectedPersonId}
          selectedEraId={selectedEraId}
          yearSpanLabel={yearSpanLabel}
          metricLabel={metricLabel}
          stageColorMap={stageColorMap}
          stageLabelMap={stageLabelMap}
          onToggleDrawer={() => {
            setDrawerExpanded((open) => !open);
          }}
          onCloseStop={() => {
            setDrawerExpanded(false);
            if (stepIndex >= 0) {
              applyJourney(journeyReset(journey));
            } else {
              setPlaying(false);
              handleCanvasSelectStop(null);
            }
          }}
          onClearFilters={handleClearFilters}
          onApplyJourney={applyJourney}
          onResetAllStops={() => {
            setDrawerExpanded(false);
          }}
        />

        <MapZoomControls
          onZoomIn={controller.handleZoomIn}
          onZoomOut={controller.handleZoomOut}
          onFit={controller.handleFitClick}
        />
      </main>
    </div>
  );
};
