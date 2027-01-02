import type { ArchiveBundle, KinloomSiteConfig, Person, Place } from '@kinloom/core';
import { buildPlacesDirectory, DEFAULT_MIGRATION_ERAS } from '@kinloom/core';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { DIRECTORY_JUMP_STRIP_THRESHOLD } from '../../lib/peopleDirectoryModel.js';
import {
  buildPlacesDirectorySearchParams,
  buildPlacesDirectorySections,
  computeRegionFilters,
  computeStageCounts,
  filterPlacesDirectory,
  type PlacesDirectoryView,
  parsePlacesDirectorySearchParams,
} from '../../lib/placesDirectoryModel.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';

const PLACES_QUERY_URL_COMMIT_MS = 160;

export function usePlacesDirectoryState(options: {
  readonly siteConfig: KinloomSiteConfig;
  readonly bundle: ArchiveBundle | null;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly peopleById: ReadonlyMap<string, Person>;
}) {
  const { siteConfig, bundle, placesById, peopleById } = options;
  const [searchParams, setSearchParams] = useSearchParams();
  const [expandedSections, setExpandedSections] = useState<ReadonlySet<string>>(() => new Set());
  const [queryDraft, setQueryDraft] = useState<{
    readonly baseUrlQuery: string;
    readonly value: string;
  } | null>(null);
  const queryCommitTimerRef = useRef<number | null>(null);

  const migrationEras = useMemo(
    () => (siteConfig.migrationEras.length > 0 ? siteConfig.migrationEras : DEFAULT_MIGRATION_ERAS),
    [siteConfig.migrationEras]
  );

  const directory = useMemo(
    () => (bundle ? buildPlacesDirectory(bundle, placesById, peopleById, migrationEras) : []),
    [bundle, placesById, peopleById, migrationEras]
  );

  const stageCounts = useMemo(() => computeStageCounts(directory, migrationEras), [directory, migrationEras]);

  const stageFilters = useMemo(
    () => [
      { id: 'all', label: KINLOOM_VOCABULARY.place.placesFilterAll },
      ...migrationEras
        .filter((era) => (stageCounts[era.id] ?? 0) > 0)
        .map((era) => ({ id: era.id, label: era.label })),
    ],
    [migrationEras, stageCounts]
  );

  const regionFilters = useMemo(() => computeRegionFilters(directory), [directory]);
  const validStageIds = useMemo(() => new Set(stageFilters.map((f) => f.id)), [stageFilters]);
  const validRegionIds = useMemo(() => new Set(['all', ...regionFilters.map((r) => r.id)]), [regionFilters]);

  const {
    view,
    stage,
    region,
    query: urlQuery,
  } = useMemo(
    () => parsePlacesDirectorySearchParams(searchParams, validStageIds, validRegionIds),
    [searchParams, validStageIds, validRegionIds]
  );

  const query = queryDraft !== null && queryDraft.baseUrlQuery === urlQuery ? queryDraft.value : urlQuery;

  const clearPendingQueryCommit = useCallback(() => {
    if (queryCommitTimerRef.current !== null) {
      window.clearTimeout(queryCommitTimerRef.current);
      queryCommitTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearPendingQueryCommit, [clearPendingQueryCommit]);

  const latestUrlStateRef = useRef({ view, stage, region, urlQuery });
  useEffect(() => {
    latestUrlStateRef.current = { view, stage, region, urlQuery };
  }, [view, stage, region, urlQuery]);

  const updateQueryState = useCallback(
    (
      patch: Partial<{ view: PlacesDirectoryView; stage: string; region: string; query: string }>,
      replace = false
    ) => {
      clearPendingQueryCommit();
      setQueryDraft(null);
      const next = buildPlacesDirectorySearchParams({
        view: patch.view ?? view,
        stage: patch.stage ?? stage,
        region: patch.region ?? region,
        query: patch.query ?? query,
      });
      setSearchParams(next, { replace });
    },
    [clearPendingQueryCommit, view, stage, region, query, setSearchParams]
  );

  const handleViewChange = useCallback(
    (nextView: PlacesDirectoryView) => {
      setExpandedSections(new Set());
      updateQueryState({ view: nextView, region: nextView === 'region' ? region : 'all' }, false);
    },
    [region, updateQueryState]
  );

  const handleRegionChange = useCallback(
    (nextRegion: string) => {
      setExpandedSections(new Set());
      updateQueryState({ region: nextRegion }, false);
    },
    [updateQueryState]
  );

  const handleQueryChange = useCallback(
    (nextQuery: string) => {
      const baseUrlQuery = latestUrlStateRef.current.urlQuery;
      setQueryDraft({ baseUrlQuery, value: nextQuery });
      clearPendingQueryCommit();
      queryCommitTimerRef.current = window.setTimeout(() => {
        queryCommitTimerRef.current = null;
        const current = latestUrlStateRef.current;
        if (nextQuery === current.urlQuery) {
          setQueryDraft(null);
          return;
        }
        const next = buildPlacesDirectorySearchParams({
          view: current.view,
          stage: current.stage,
          region: current.region,
          query: nextQuery,
        });
        setSearchParams(next, { replace: true });
      }, PLACES_QUERY_URL_COMMIT_MS);
    },
    [clearPendingQueryCommit, setSearchParams]
  );

  const handleClearStage = useCallback(() => {
    setExpandedSections(new Set());
    updateQueryState({ stage: 'all' }, false);
  }, [updateQueryState]);

  const handleClearFilters = useCallback(() => {
    setExpandedSections(new Set());
    updateQueryState({ stage: 'all', region: 'all', query: '' }, false);
  }, [updateQueryState]);

  const handleExpandSection = useCallback((sectionId: string) => {
    setExpandedSections((prev) => {
      const next = new Set(prev);
      next.add(sectionId);
      return next;
    });
  }, []);

  const effectiveRegion = view === 'region' ? region : 'all';
  const deferredQuery = useDeferredValue(query);
  const activeStageLabel =
    stage !== 'all' ? (stageFilters.find((f) => f.id === stage)?.label ?? stage) : null;

  const filtered = useMemo(
    () => filterPlacesDirectory({ directory, stage, region: effectiveRegion, query: deferredQuery }),
    [directory, stage, effectiveRegion, deferredQuery]
  );

  const sections = useMemo(() => buildPlacesDirectorySections({ entries: filtered, view }), [filtered, view]);
  const showJumpStrip = filtered.length > DIRECTORY_JUMP_STRIP_THRESHOLD && sections.length > 1;
  const hasActiveFilters = stage !== 'all' || effectiveRegion !== 'all' || query.trim().length > 0;

  return {
    directory,
    regionFilters,
    view,
    query,
    effectiveRegion,
    activeStageLabel,
    filtered,
    sections,
    expandedSections,
    showJumpStrip,
    hasActiveFilters,
    handleViewChange,
    handleRegionChange,
    handleQueryChange,
    handleClearStage,
    handleClearFilters,
    handleExpandSection,
  };
}
