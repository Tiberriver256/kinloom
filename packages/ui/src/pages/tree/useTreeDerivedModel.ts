import type { ArchiveBundle, Person, Place } from '@kinloom/core';
import { buildPersonThumbMap, resolveDefaultBranchId } from '@kinloom/core';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { SetURLSearchParams } from 'react-router-dom';
import type { ArchiveDataContextValue } from '../../context/ArchiveDataContext.js';
import type { TreeLineageMode, TreeViewSurface } from '../../lib/archivalTreeModel.js';
import {
  buildArchivalTreeModel,
  computeArchivalDiagramLayout,
  computeLineageSpotlight,
  EMPTY_DIAGRAM_LAYOUT,
  isTreeSearchEligible,
  searchTreePeople,
} from '../../lib/archivalTreeModel.js';
import { resolveDefaultFanFocalPerson } from '../../lib/tree/fanChartLayout.js';
import {
  buildNextTreeSearchParams,
  computeTreeBranchCounts,
  readInitialTreePreferences,
  type TreeSearchParamsPatch,
} from './treePageHelpers.js';

export interface UseTreeDerivedModelParams {
  readonly bundle: ArchiveBundle | null;
  readonly siteConfig: ArchiveDataContextValue['siteConfig'];
  readonly placesById: ReadonlyMap<string, Place>;
  readonly searchParams: URLSearchParams;
  readonly setSearchParams: SetURLSearchParams;
}

export function useTreeDerivedModel({
  bundle,
  siteConfig,
  placesById,
  searchParams,
  setSearchParams,
}: UseTreeDerivedModelParams) {
  const personThumbMap = useMemo(
    () => (bundle ? buildPersonThumbMap(bundle) : new Map<string, string>()),
    [bundle]
  );
  const serializedSearch = searchParams.toString();
  const initialPrefs = useMemo(() => readInitialTreePreferences(searchParams), [searchParams]);
  const defaultBranchId = useMemo(() => resolveDefaultBranchId(siteConfig), [siteConfig]);

  // URL searchParams are the single source of truth; derive view state directly without syncing via useEffect.
  const surface: TreeViewSurface = initialPrefs.surface;
  const mode: TreeLineageMode = 'full';
  const maxGenerations: number | null = initialPrefs.maxGenerations;
  const branchFilter: string = initialPrefs.branchFilter;
  const [selectedPersonId, setSelectedPersonId] = useState<string | null>(null);
  const [expandedUnionIds, setExpandedUnionIds] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [anchorQuery, setAnchorQuery] = useState<string>('');
  const searchParamsRef = useRef<URLSearchParams>(searchParams);
  const setSearchParamsRef = useRef<SetURLSearchParams>(setSearchParams);

  useLayoutEffect(() => {
    searchParamsRef.current = searchParams;
    setSearchParamsRef.current = setSearchParams;
  }, [searchParams, setSearchParams, serializedSearch]);

  const commitTreeSearchParams = useCallback((patch: TreeSearchParamsPatch): void => {
    const currentParams = searchParamsRef.current;
    const nextParams = buildNextTreeSearchParams(currentParams, patch);
    if (nextParams.toString() !== currentParams.toString()) {
      setSearchParamsRef.current(nextParams);
    }
  }, []);

  const setSurface = useCallback(
    (nextSurface: TreeViewSurface): void => {
      commitTreeSearchParams({ surface: nextSurface });
    },
    [commitTreeSearchParams]
  );
  const setMode = useCallback((_nextMode: TreeLineageMode): void => {}, []);
  const setMaxGenerations = useCallback(
    (nextDepth: number | null): void => {
      commitTreeSearchParams({ maxGenerations: nextDepth });
    },
    [commitTreeSearchParams]
  );
  const setBranchFilter = useCallback(
    (nextBranch: string): void => {
      commitTreeSearchParams({ branch: nextBranch });
    },
    [commitTreeSearchParams]
  );

  const fullPeopleById = useMemo(
    () => (bundle ? new Map(bundle.people.map((p) => [p.id, p])) : new Map<string, Person>()),
    [bundle]
  );

  const anchorSlugParam = searchParams.get('anchor')?.trim() || null;
  const activeAnchorPerson = useMemo(
    () =>
      bundle && anchorSlugParam
        ? (bundle.people.find(
            (p) => p.slug === anchorSlugParam && isTreeSearchEligible(p, bundle.meta.build_mode)
          ) ?? null)
        : null,
    [bundle, anchorSlugParam]
  );

  const branchCounts = useMemo(
    () => computeTreeBranchCounts(bundle, defaultBranchId),
    [bundle, defaultBranchId]
  );
  const populatedBranches = useMemo(
    () => siteConfig.branches.filter((b) => (branchCounts[b.id] || 0) > 0),
    [siteConfig.branches, branchCounts]
  );
  const branchLabelsById = useMemo(
    () => new Map<string, string>(siteConfig.branches.map((b) => [b.id, b.label])),
    [siteConfig.branches]
  );
  const directModeBranchIds = useMemo(
    () => siteConfig.branches.filter((b) => b.supportsDirectMode).map((b) => b.id),
    [siteConfig.branches]
  );
  const activeBranchConfig = useMemo(
    () => siteConfig.branches.find((b) => b.id === branchFilter),
    [siteConfig.branches, branchFilter]
  );

  const activeBranchLabel =
    branchFilter === 'all' ? siteConfig.site.familyName : (activeBranchConfig?.label ?? branchFilter);
  const showDirectToggle = false;

  const model = useMemo(
    () =>
      buildArchivalTreeModel({
        people: bundle?.people ?? [],
        kinship: bundle?.kinship ?? [],
        branchFilter: branchFilter === 'all' ? null : branchFilter,
        defaultBranchId,
        directModeBranchIds: directModeBranchIds.length > 0 ? directModeBranchIds : undefined,
        mode: 'full',
        expandedUnionIds,
        anchorPersonId: surface === 'fan' ? (activeAnchorPerson?.id ?? null) : null,
        maxGenerations: null,
      }),
    [
      bundle,
      branchFilter,
      defaultBranchId,
      directModeBranchIds,
      expandedUnionIds,
      activeAnchorPerson,
      surface,
    ]
  );

  const diagramLayout = useMemo(
    () => (surface === 'diagram' ? computeArchivalDiagramLayout(model) : EMPTY_DIAGRAM_LAYOUT),
    [surface, model]
  );
  const selectedPerson = useMemo(
    () =>
      selectedPersonId
        ? (fullPeopleById.get(selectedPersonId) ?? model.peopleById.get(selectedPersonId) ?? null)
        : null,
    [selectedPersonId, fullPeopleById, model.peopleById]
  );
  const fanFocalPerson = useMemo(() => {
    if (!bundle) {
      return null;
    }
    return resolveDefaultFanFocalPerson({
      people: bundle.people,
      kinship: bundle.kinship,
      preferredPersonId: activeAnchorPerson?.id ?? null,
    });
  }, [bundle, activeAnchorPerson]);

  const spotlight = useMemo(
    () =>
      selectedPerson
        ? computeLineageSpotlight({ selectedPersonId: selectedPerson.id, model, bundle, placesById })
        : null,
    [selectedPerson, model, bundle, placesById]
  );
  const searchCandidates = useMemo(
    () =>
      bundle
        ? searchTreePeople({
            query: searchQuery,
            people: bundle.people,
            buildMode: bundle.meta.build_mode,
            model,
            branchFilter,
            defaultBranchId,
            branchLabelsById,
            limit: 10,
          })
        : [],
    [bundle, searchQuery, model, branchFilter, defaultBranchId, branchLabelsById]
  );
  const anchorCandidates = useMemo(
    () =>
      bundle
        ? searchTreePeople({
            query: anchorQuery,
            people: bundle.people,
            buildMode: bundle.meta.build_mode,
            model,
            branchFilter: 'all',
            defaultBranchId,
            branchLabelsById,
            limit: 12,
            rankingMode: 'anchor',
          })
        : [],
    [bundle, anchorQuery, model, defaultBranchId, branchLabelsById]
  );

  return {
    personThumbMap,
    defaultBranchId,
    surface,
    setSurface,
    mode,
    setMode,
    maxGenerations,
    setMaxGenerations,
    branchFilter,
    setBranchFilter,
    selectedPersonId,
    setSelectedPersonId,
    expandedUnionIds,
    setExpandedUnionIds,
    searchQuery,
    setSearchQuery,
    anchorQuery,
    setAnchorQuery,
    commitTreeSearchParams,
    fullPeopleById,
    activeAnchorPerson,
    fanFocalPerson,
    branchCounts,
    populatedBranches,
    branchLabelsById,
    activeBranchLabel,
    showDirectToggle,
    model,
    diagramLayout,
    selectedPerson,
    spotlight,
    searchCandidates,
    anchorCandidates,
  };
}
