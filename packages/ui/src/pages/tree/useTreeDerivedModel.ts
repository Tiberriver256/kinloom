import type { ArchiveBundle, Person, Place } from '@kinloom/core';
import { buildPersonThumbMap, resolveDefaultBranchId } from '@kinloom/core';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { NavigationType, SetURLSearchParams } from 'react-router-dom';
import type { ArchiveDataContextValue } from '../../context/ArchiveDataContext.js';
import type { ArchivalDiagramLayout, TreeLineageMode, TreeViewSurface } from '../../lib/archivalTreeModel.js';
import {
  buildArchivalTreeModel,
  computeArchivalDiagramLayout,
  computeLineageSpotlight,
  EMPTY_DIAGRAM_LAYOUT,
  isTreeSearchEligible,
} from '../../lib/archivalTreeModel.js';
import {
  buildFanChartModel,
  FAN_DEFAULT_GENERATIONS,
  FAN_MAX_GENERATIONS,
  FAN_MAX_PROPORTIONAL_GENERATIONS,
  FAN_MIN_GENERATIONS,
  type FanLayoutMode,
  resolveDefaultFanFocalPerson,
} from '../../lib/tree/fanChartLayout.js';
import {
  buildTreeColorOverlay,
  buildTreeResearchCluesOverlay,
  type TreeColorOverlayResult,
  type TreeResearchCluesOverlayResult,
} from '../../lib/tree/treeColorOverlays.js';
import { resolveTreeKinshipPath } from '../../lib/tree/treeKinshipPath.js';
import type { TreeColorMode } from '../../lib/tree/types.js';
import type { TreeLayoutWorkerResponse } from './treeLayout.worker.js';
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
  const [colorMode, setColorModeState] = useState<TreeColorMode>('branch');
  const [activeLegendKey, setActiveLegendKey] = useState<string | null>(null);
  const [showResearchClues, setShowResearchCluesState] = useState<boolean>(false);
  const [fanLayoutMode, setFanLayoutModeState] = useState<FanLayoutMode>('ahnentafel');
  const [fanMaxGenerations, setFanMaxGenerationsState] = useState<number>(() =>
    typeof window !== 'undefined' && window.innerWidth <= 767 ? 3 : FAN_DEFAULT_GENERATIONS
  );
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

  const setColorMode = useCallback((nextMode: TreeColorMode): void => {
    setColorModeState(nextMode);
    setActiveLegendKey((prev) => (prev?.startsWith('frontier:') ? prev : null));
  }, []);

  const setShowResearchClues = useCallback((next: boolean): void => {
    setShowResearchCluesState(next);
    if (!next) {
      setActiveLegendKey((prev) => (prev?.startsWith('frontier:') ? null : prev));
    }
  }, []);

  const toggleLegendFilterKey = useCallback((key: string): void => {
    setActiveLegendKey((prev) => (prev === key ? null : key));
  }, []);

  const clearLegendFilter = useCallback((): void => {
    setActiveLegendKey(null);
  }, []);

  const setFanLayoutMode = useCallback((nextMode: FanLayoutMode): void => {
    setFanLayoutModeState(nextMode);
    if (nextMode === 'ahnentafel') {
      setFanMaxGenerationsState((prev) => Math.min(prev, FAN_MAX_GENERATIONS));
    }
  }, []);

  const setFanMaxGenerations = useCallback((nextDepth: number): void => {
    const clamped = Math.max(FAN_MIN_GENERATIONS, Math.min(FAN_MAX_PROPORTIONAL_GENERATIONS, nextDepth));
    setFanMaxGenerationsState(clamped);
    if (clamped > FAN_MAX_GENERATIONS) {
      setFanLayoutModeState('proportional');
    }
  }, []);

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

  const useWorkerLayout =
    surface === 'diagram' &&
    model.peopleById.size >= 200 &&
    typeof Worker !== 'undefined' &&
    typeof window !== 'undefined';

  const syncDiagramLayout = useMemo(
    () =>
      surface === 'diagram' && !useWorkerLayout ? computeArchivalDiagramLayout(model) : EMPTY_DIAGRAM_LAYOUT,
    [surface, useWorkerLayout, model]
  );

  const [workerDiagramLayout, setWorkerDiagramLayout] = useState<{
    readonly model: typeof model | null;
    readonly layout: ArchivalDiagramLayout;
  }>({ model: null, layout: EMPTY_DIAGRAM_LAYOUT });

  const layoutWorkerRef = useRef<Worker | null>(null);
  const layoutRequestIdRef = useRef(0);

  useEffect(() => {
    return (): void => {
      layoutWorkerRef.current?.terminate();
      layoutWorkerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!useWorkerLayout) {
      return undefined;
    }
    let worker = layoutWorkerRef.current;
    if (!worker) {
      try {
        worker = new Worker(new URL('./treeLayout.worker.js', import.meta.url), { type: 'module' });
        layoutWorkerRef.current = worker;
      } catch {
        // Worker construction unavailable in restricted environments; fall back synchronously.
        setWorkerDiagramLayout({ model, layout: computeArchivalDiagramLayout(model) });
        return undefined;
      }
    }
    layoutRequestIdRef.current += 1;
    const requestId = layoutRequestIdRef.current;
    const handleMessage = (event: MessageEvent<TreeLayoutWorkerResponse>): void => {
      if (event.data.requestId === requestId) {
        setWorkerDiagramLayout({ model, layout: event.data.layout });
      }
    };
    const handleError = (): void => {
      if (layoutRequestIdRef.current === requestId) {
        setWorkerDiagramLayout({ model, layout: computeArchivalDiagramLayout(model) });
      }
    };
    worker.addEventListener('message', handleMessage);
    worker.addEventListener('error', handleError);
    worker.postMessage({ requestId, model });
    return (): void => {
      worker.removeEventListener('message', handleMessage);
      worker.removeEventListener('error', handleError);
    };
  }, [useWorkerLayout, model]);

  const diagramLayout =
    surface !== 'diagram'
      ? EMPTY_DIAGRAM_LAYOUT
      : useWorkerLayout
        ? workerDiagramLayout.layout
        : syncDiagramLayout;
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

  const fanModel = useMemo(() => {
    if (surface !== 'fan' || !bundle) {
      return null;
    }
    return buildFanChartModel({
      people: bundle.people,
      kinship: bundle.kinship,
      focalPersonId: fanFocalPerson?.id ?? null,
      maxGenerations: fanMaxGenerations,
      layoutMode: fanLayoutMode,
    });
  }, [surface, bundle, fanFocalPerson, fanMaxGenerations, fanLayoutMode]);

  const overlayPeople = useMemo<readonly Person[]>(() => {
    if (surface === 'fan') {
      if (!fanModel?.focalPerson) {
        return [];
      }
      const seen = new Set<string>([fanModel.focalPerson.id]);
      const list: Person[] = [fanModel.focalPerson];
      for (const wedge of fanModel.wedges) {
        if (wedge.person && !seen.has(wedge.person.id)) {
          seen.add(wedge.person.id);
          list.push(wedge.person);
        }
      }
      return list;
    }
    return model.visiblePeople;
  }, [surface, fanModel, model.visiblePeople]);

  const colorOverlay = useMemo<TreeColorOverlayResult>(() => {
    if (colorMode === 'branch') {
      return { mode: 'branch', byPersonId: new Map(), legendItems: [] };
    }
    return buildTreeColorOverlay({
      mode: colorMode,
      people: overlayPeople,
      bundle,
      placesById,
      branchLabelsById,
      defaultBranchId,
      personThumbMap,
    });
  }, [colorMode, overlayPeople, bundle, placesById, branchLabelsById, defaultBranchId, personThumbMap]);

  const researchCluesOverlay = useMemo<TreeResearchCluesOverlayResult>(() => {
    if (!showResearchClues) {
      return { byPersonId: new Map(), legendItems: [] };
    }
    return buildTreeResearchCluesOverlay(overlayPeople);
  }, [showResearchClues, overlayPeople]);

  const dimmedPersonIds = useMemo<ReadonlySet<string> | null>(() => {
    if (!activeLegendKey) {
      return null;
    }
    const dimmed = new Set<string>();
    const isFrontierFilter = activeLegendKey.startsWith('frontier:');
    for (const person of overlayPeople) {
      const matchedKey = isFrontierFilter
        ? researchCluesOverlay.byPersonId.get(person.id)?.key
        : colorOverlay.byPersonId.get(person.id)?.key;
      if (matchedKey !== activeLegendKey) {
        dimmed.add(person.id);
      }
    }
    return dimmed;
  }, [activeLegendKey, overlayPeople, researchCluesOverlay.byPersonId, colorOverlay.byPersonId]);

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
    fanModel,
    fanLayoutMode,
    setFanLayoutMode,
    fanMaxGenerations,
    setFanMaxGenerations,
    colorMode,
    setColorMode,
    colorOverlay,
    showResearchClues,
    setShowResearchClues,
    researchCluesOverlay,
    activeLegendKey,
    toggleLegendFilterKey,
    clearLegendFilter,
    dimmedPersonIds,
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
