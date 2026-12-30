import type { ArchiveBundle, Person, Place } from '@kinloom/core';
import { buildPersonThumbMap, resolveDefaultBranchId } from '@kinloom/core';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { NavigationType, SetURLSearchParams } from 'react-router-dom';
import type { ArchiveDataContextValue } from '../../context/ArchiveDataContext.js';
import type { TreeLineageMode, TreeViewSurface } from '../../lib/archivalTreeModel.js';
import {
  buildArchivalTreeModel,
  computeArchivalDiagramLayout,
  computeLineageSpotlight,
  EMPTY_DIAGRAM_LAYOUT,
  isTreeSearchEligible,
} from '../../lib/archivalTreeModel.js';
import { resolveDefaultFanFocalPerson } from '../../lib/tree/fanFocalPerson.js';
import { resolveTreeKinshipPath } from '../../lib/tree/treeKinshipPath.js';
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
  readonly locationKey?: string | undefined;
  readonly navigationType?: NavigationType | undefined;
}

export function useTreeDerivedModel({
  bundle,
  siteConfig,
  placesById,
  searchParams,
  setSearchParams,
  locationKey = '',
  navigationType,
}: UseTreeDerivedModelParams) {
  const personThumbMap = useMemo(
    () => (bundle ? buildPersonThumbMap(bundle) : new Map<string, string>()),
    [bundle]
  );
  const initialPrefs = useMemo(() => readInitialTreePreferences(searchParams), [searchParams]);
  const defaultBranchId = useMemo(() => resolveDefaultBranchId(siteConfig), [siteConfig]);

  // URL searchParams are the single source of truth; derive view state directly without syncing via useEffect.
  const surface: TreeViewSurface = initialPrefs.surface;
  const mode: TreeLineageMode = 'full';
  const maxGenerations: number | null = initialPrefs.maxGenerations;
  const branchFilter: string = initialPrefs.branchFilter;
  const [selectedPersonId, setSelectedPersonId] = useState<string | null>(null);
  const [expandedUnionIds, setExpandedUnionIds] = useState<ReadonlySet<string>>(() => new Set<string>());
  const latestSearchParamsRef = useRef<URLSearchParams>(searchParams);
  const setSearchParamsRef = useRef<SetURLSearchParams>(setSearchParams);
  const pendingSearchCommitsRef = useRef<string[]>([]);

  useLayoutEffect(() => {
    setSearchParamsRef.current = setSearchParams;
  }, [setSearchParams]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: locationKey ensures A -> B -> A coalesced pushes still drain pendingSearchCommitsRef
  useLayoutEffect(() => {
    const pending = pendingSearchCommitsRef.current;
    if (navigationType === 'POP' || pending.length === 0) {
      pending.length = 0;
      latestSearchParamsRef.current = searchParams;
      return;
    }
    const matchedIndex = pending.lastIndexOf(searchParams.toString());
    if (matchedIndex !== -1) {
      pending.splice(0, matchedIndex + 1);
      if (pending.length === 0) {
        latestSearchParamsRef.current = searchParams;
      }
      return;
    }
    pending.length = 0;
    latestSearchParamsRef.current = searchParams;
  }, [searchParams, locationKey, navigationType]);

  const commitTreeSearchParams = useCallback((patch: TreeSearchParamsPatch): void => {
    const currentParams = latestSearchParamsRef.current;
    const nextParams = buildNextTreeSearchParams(currentParams, patch);
    const nextSerialized = nextParams.toString();
    if (nextSerialized !== currentParams.toString()) {
      latestSearchParamsRef.current = nextParams;
      pendingSearchCommitsRef.current.push(nextSerialized);
      setSearchParamsRef.current(nextParams);
    }
  }, []);

  const hasPendingSearchCommits = useCallback((): boolean => pendingSearchCommitsRef.current.length > 0, []);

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
    if (surface !== 'fan' || !bundle) {
      return null;
    }
    return resolveDefaultFanFocalPerson({
      people: bundle.people,
      kinship: bundle.kinship,
      preferredPersonId: activeAnchorPerson?.id ?? null,
    });
  }, [surface, bundle, activeAnchorPerson]);

  const spotlight = useMemo(
    () =>
      selectedPerson
        ? computeLineageSpotlight({ selectedPersonId: selectedPerson.id, model, bundle, placesById })
        : null,
    [selectedPerson, model, bundle, placesById]
  );

  const kinshipPath = useMemo(
    () =>
      resolveTreeKinshipPath({
        tokens: initialPrefs.kinshipPathTokens,
        bundle,
        model,
      }),
    [initialPrefs.kinshipPathTokens, bundle, model]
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
    commitTreeSearchParams,
    hasPendingSearchCommits,
    fullPeopleById,
    activeAnchorPerson,
    fanFocalPerson,
    branchCounts,
    populatedBranches,
    branchLabelsById,
    activeBranchLabel,
    model,
    diagramLayout,
    selectedPerson,
    spotlight,
    kinshipPath,
  };
}
