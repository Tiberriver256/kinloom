import type { LineageRouteMode, MapJourneyState, MigrationEraConfig, MigrationStop } from '@kinloom/core';
import {
  buildMigrationSegments,
  buildMigrationStops,
  buildPerPersonMigrationSegments,
  DEFAULT_MIGRATION_ERAS,
  journeyReset,
} from '@kinloom/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useOptionalOnboarding } from '../../context/OnboardingContext.js';
import { useThemePreference } from '../../hooks/useThemePreference.js';
import { buildMapSearchParams } from './mapOverlayData.js';
import {
  buildStageColorMap,
  buildStageLabelMap,
  countStopsByEra,
  resolveExternalMapUrlState,
  selectMapPeople,
} from './mapPageHelpers.js';

let lastMigrationStopsCache: {
  readonly bundle: unknown;
  readonly placesById: unknown;
  readonly peopleById: unknown;
  readonly personId: string;
  readonly migrationEras: readonly MigrationEraConfig[];
  readonly stops: readonly MigrationStop[];
} | null = null;

function getMemoizedMigrationStops(
  bundle: Parameters<typeof buildMigrationStops>[0],
  placesById: Parameters<typeof buildMigrationStops>[1],
  peopleById: Parameters<typeof buildMigrationStops>[2],
  personId: string,
  migrationEras: readonly MigrationEraConfig[]
): readonly MigrationStop[] {
  if (
    lastMigrationStopsCache &&
    lastMigrationStopsCache.bundle === bundle &&
    lastMigrationStopsCache.placesById === placesById &&
    lastMigrationStopsCache.peopleById === peopleById &&
    lastMigrationStopsCache.personId === personId &&
    lastMigrationStopsCache.migrationEras === migrationEras
  ) {
    return lastMigrationStopsCache.stops;
  }
  const stops = buildMigrationStops(bundle, placesById, peopleById, {
    personIdFilter: personId === 'all' ? null : personId,
    migrationEras,
  });
  lastMigrationStopsCache = { bundle, placesById, peopleById, personId, migrationEras, stops };
  return stops;
}

function resolveScopedInitialStop(
  stops: readonly MigrationStop[],
  personId: string,
  eraId: string
): string | null {
  if (personId === 'all' && eraId === 'all') {
    return null;
  }
  const scoped = eraId === 'all' ? stops : stops.filter((s) => s.lineageStage === eraId);
  return scoped[0]?.id ?? null;
}

export function useMapJourneyState() {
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
  const stageColorMap = useMemo(() => buildStageColorMap(migrationEras, isDark), [migrationEras, isDark]);
  const stageLabelMap = useMemo(() => buildStageLabelMap(migrationEras), [migrationEras]);
  const selectablePeople = useMemo(() => selectMapPeople(bundle), [bundle]);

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
      const personSlugOrId =
        nextState.personId === 'all' ? 'all' : peopleById.get(nextState.personId)?.slug || nextState.personId;
      const nextParams = buildMapSearchParams({
        personSlugOrId,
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
    [peopleById, searchParams, setSearchParams]
  );

  useEffect(() => {
    if (!bundle) {
      return;
    }
    const currentSearch = searchParams.toString();
    if (lastWrittenSearchRef.current === currentSearch) {
      return;
    }
    lastWrittenSearchRef.current = currentSearch;

    const resolved = resolveExternalMapUrlState({
      bundle,
      searchParams,
      validEraIds,
      placesById,
      peopleById,
      placesBySlug,
      migrationEras,
    });
    setPlaying(false);
    setDrawerExpanded(false);
    setSelectedPersonId(resolved.personId);
    setSelectedEraId(resolved.eraId);
    setRouteMode(resolved.mode);
    setStepIndex(resolved.stepIndex);
    setSelectedStopId(resolved.stopId);
  }, [bundle, searchParams, validEraIds, placesById, peopleById, placesBySlug, migrationEras]);

  const allStopsForPerson = useMemo(
    () =>
      bundle
        ? getMemoizedMigrationStops(bundle, placesById, peopleById, selectedPersonId, migrationEras)
        : [],
    [bundle, placesById, peopleById, selectedPersonId, migrationEras]
  );

  const stops = useMemo(
    () =>
      selectedEraId === 'all'
        ? allStopsForPerson
        : allStopsForPerson.filter((stop) => stop.lineageStage === selectedEraId),
    [allStopsForPerson, selectedEraId]
  );

  const eraStopCounts = useMemo(() => countStopsByEra(allStopsForPerson), [allStopsForPerson]);
  const visibleStops = useMemo(
    () => (stepIndex < 0 || stepIndex >= stops.length ? stops : stops.slice(0, stepIndex + 1)),
    [stops, stepIndex]
  );

  const usePerPersonSegments = selectedPersonId === 'all' && routeMode === 'per-person';
  const allSegments = useMemo(
    () =>
      usePerPersonSegments ? buildPerPersonMigrationSegments(stops, 18) : buildMigrationSegments(stops, 18),
    [stops, usePerPersonSegments]
  );
  const segments = useMemo(() => {
    if (visibleStops === stops) {
      return allSegments;
    }
    return usePerPersonSegments
      ? buildPerPersonMigrationSegments(visibleStops, 18)
      : buildMigrationSegments(visibleStops, 18);
  }, [visibleStops, stops, allSegments, usePerPersonSegments]);

  const selectedStop = selectedStopId ? (stops.find((stop) => stop.id === selectedStopId) ?? null) : null;
  const stopIds = useMemo(() => stops.map((stop) => stop.id), [stops]);
  const journey = useMemo<MapJourneyState>(
    () => ({ stepIndex, playing, selectedStopId }),
    [stepIndex, playing, selectedStopId]
  );

  const handleSelectPersonId = useCallback(
    (nextPersonId: string) => {
      const nextPersonStops = bundle
        ? getMemoizedMigrationStops(bundle, placesById, peopleById, nextPersonId, migrationEras)
        : [];
      const nextStopId = resolveScopedInitialStop(nextPersonStops, nextPersonId, selectedEraId);
      setPlaying(false);
      setStepIndex(-1);
      setDrawerExpanded(false);
      setSelectedPersonId(nextPersonId);
      setSelectedStopId(nextStopId);
      syncUrlParams(
        { personId: nextPersonId, eraId: selectedEraId, stopId: nextStopId, year: null, mode: routeMode },
        false
      );
    },
    [bundle, placesById, peopleById, migrationEras, selectedEraId, routeMode, syncUrlParams]
  );

  const handleSelectEraId = useCallback(
    (nextEraId: string) => {
      const nextStopId = resolveScopedInitialStop(allStopsForPerson, selectedPersonId, nextEraId);
      setPlaying(false);
      setStepIndex(-1);
      setDrawerExpanded(false);
      setSelectedEraId(nextEraId);
      setSelectedStopId(nextStopId);
      syncUrlParams(
        { personId: selectedPersonId, eraId: nextEraId, stopId: nextStopId, year: null, mode: routeMode },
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
    syncUrlParams({ personId: 'all', eraId: 'all', stopId: null, year: null, mode: routeMode }, false);
  }, [routeMode, syncUrlParams]);

  const handleCloseStop = useCallback(() => {
    setDrawerExpanded(false);
    if (stepIndex >= 0) {
      applyJourney(journeyReset(journey));
    } else {
      setPlaying(false);
      handleCanvasSelectStop(null);
    }
  }, [stepIndex, applyJourney, journey, handleCanvasSelectStop]);

  return {
    siteConfig,
    bundle,
    placesBySlug,
    capabilities,
    loading,
    error,
    onboarding,
    searchParams,
    selectedPersonId,
    selectedEraId,
    routeMode,
    drawerExpanded,
    stepIndex,
    playing,
    selectedStopId,
    migrationEras,
    stageColorMap,
    stageLabelMap,
    selectablePeople,
    allStopsForPerson,
    stops,
    eraStopCounts,
    visibleStops,
    usePerPersonSegments,
    allSegments,
    segments,
    selectedStop,
    stopIds,
    journey,
    setSelectedPersonId,
    setSelectedStopId,
    setPlaying,
    setStepIndex,
    setDrawerExpanded,
    handleSelectPersonId,
    handleSelectEraId,
    handleSetRouteMode,
    handleCanvasSelectStop,
    applyJourney,
    handleClearFilters,
    handleCloseStop,
  };
}
