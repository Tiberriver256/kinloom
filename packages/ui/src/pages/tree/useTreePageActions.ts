import type { ArchiveBundle, Person } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { OnboardingContextValue } from '../../context/OnboardingContext.js';
import { resolveAnchorBranchFilter } from '../../lib/archivalTreeModel.js';
import {
  applyTreeFocusPlan,
  attachTreeBackgroundClickListener,
  attachTreeEscapeListener,
  isUrlSerializableFocusPerson,
  reconcileTreeViewportLayout,
} from './treeFocusEffects.js';
import type { useTreeDerivedModel } from './useTreeDerivedModel.js';
import type { useTreeViewportTransform } from './useTreeViewportTransform.js';

export interface UseTreePageActionsParams {
  readonly bundle: ArchiveBundle | null;
  readonly isReady: boolean;
  readonly searchParams: URLSearchParams;
  readonly state: ReturnType<typeof useTreeDerivedModel>;
  readonly viewport: ReturnType<typeof useTreeViewportTransform>;
  readonly didDragMoveRef: React.RefObject<boolean>;
  readonly containerRef: React.RefObject<HTMLElement | null>;
  readonly createPersonOpen: boolean;
  readonly wallPrintOpen: boolean;
  readonly onboarding: OnboardingContextValue | null;
  readonly setMobileSearchOpen: React.Dispatch<React.SetStateAction<boolean>>;
}

export function useTreePageActions({
  bundle,
  isReady,
  searchParams,
  state,
  viewport,
  didDragMoveRef,
  containerRef,
  createPersonOpen,
  wallPrintOpen,
  onboarding,
  setMobileSearchOpen,
}: UseTreePageActionsParams) {
  const [liveAnnouncement, setLiveAnnouncement] = useState<string>('');
  const [focusRequestSeq, setFocusRequestSeq] = useState<number>(0);
  const [drawerFocusRequestSeq, setDrawerFocusRequestSeq] = useState<number>(0);

  const appliedFocusSlugRef = useRef<string | null>(null);
  const pendingUrlFocusClearRef = useRef<boolean>(false);
  const pendingFocusPersonIdRef = useRef<string | null>(null);
  const pendingAnimateRef = useRef<boolean>(false);
  const prevAnchorIdRef = useRef<string | null>(null);
  const lastFitKeyRef = useRef<string | null>(null);
  const lastFocusedNodeRef = useRef<Element | null>(null);
  const searchParamsRef = useRef<URLSearchParams>(searchParams);
  const surfaceRef = useRef(state.surface);
  const expandedUnionIdsRef = useRef<ReadonlySet<string>>(state.expandedUnionIds);
  const onboardingRef = useRef<OnboardingContextValue | null>(onboarding);

  useLayoutEffect(() => {
    searchParamsRef.current = searchParams;
    surfaceRef.current = state.surface;
    expandedUnionIdsRef.current = state.expandedUnionIds;
    onboardingRef.current = onboarding;
  }, [searchParams, state.surface, state.expandedUnionIds, onboarding]);

  useEffect(() => {
    document.documentElement.classList.toggle(
      'tree-viewport-lock',
      state.surface === 'diagram' || state.surface === 'loom'
    );
    return (): void => {
      document.documentElement.classList.remove('tree-viewport-lock');
    };
  }, [state.surface]);

  const handleClearFocus = useCallback((): void => {
    appliedFocusSlugRef.current = null;
    pendingUrlFocusClearRef.current = Boolean(searchParamsRef.current.get('focus')?.trim());
    state.setSelectedPersonId(null);
    state.commitTreeSearchParams({ focusSlug: null });
    setDrawerFocusRequestSeq(0);
    setLiveAnnouncement('Lineage focus cleared.');
    const prev = lastFocusedNodeRef.current;
    if (prev?.isConnected && typeof (prev as HTMLElement).focus === 'function') {
      (prev as HTMLElement).focus();
    }
    lastFocusedNodeRef.current = null;
  }, [state.setSelectedPersonId, state.commitTreeSearchParams]);

  useEffect(() => {
    if (!state.selectedPersonId || createPersonOpen || wallPrintOpen) {
      return undefined;
    }
    return attachTreeEscapeListener(handleClearFocus);
  }, [state.selectedPersonId, createPersonOpen, wallPrintOpen, handleClearFocus]);

  const handleToggleUnionSiblings = useCallback(
    (unionId: string): void => {
      const wasExpanded = expandedUnionIdsRef.current.has(unionId);
      state.setExpandedUnionIds((prev) => {
        const next = new Set(prev);
        if (next.has(unionId)) {
          next.delete(unionId);
        } else {
          next.add(unionId);
        }
        return next;
      });
      setLiveAnnouncement(wasExpanded ? 'Collapsed sibling group.' : 'Expanded sibling group.');
    },
    [state.setExpandedUnionIds]
  );

  const handleSelectPerson = useCallback(
    (person: Person, fromKeyboard = false): void => {
      if (surfaceRef.current === 'diagram' && !fromKeyboard && didDragMoveRef.current) {
        return;
      }
      if (typeof document !== 'undefined' && document.activeElement) {
        lastFocusedNodeRef.current = document.activeElement;
      }
      state.setSelectedPersonId(person.id);
      if (isUrlSerializableFocusPerson(person)) {
        pendingUrlFocusClearRef.current = false;
        appliedFocusSlugRef.current = person.slug;
        state.commitTreeSearchParams({ focusSlug: person.slug });
      } else {
        appliedFocusSlugRef.current = null;
        pendingUrlFocusClearRef.current = Boolean(searchParamsRef.current.get('focus')?.trim());
        state.commitTreeSearchParams({ focusSlug: null });
      }
      if (fromKeyboard) {
        setDrawerFocusRequestSeq((seq) => seq + 1);
      } else {
        setDrawerFocusRequestSeq(0);
      }
      onboardingRef.current?.recordSignal('tree_focus');
      setLiveAnnouncement(`Focused ${person.full_name} and traced direct lineage.`);
    },
    [state.setSelectedPersonId, state.commitTreeSearchParams, didDragMoveRef]
  );

  const handleFocusAndCenterPerson = useCallback(
    (person: Person): void => {
      if (isUrlSerializableFocusPerson(person)) {
        pendingUrlFocusClearRef.current = false;
        appliedFocusSlugRef.current = person.slug;
      } else {
        appliedFocusSlugRef.current = null;
        pendingUrlFocusClearRef.current = Boolean(searchParams.get('focus')?.trim());
      }
      applyTreeFocusPlan({
        person,
        model: state.model,
        branchFilter: state.branchFilter,
        defaultBranchId: state.defaultBranchId,
        mode: state.mode,
        maxGenerations: state.maxGenerations,
        setBranchFilter: state.setBranchFilter,
        setMode: state.setMode,
        setMaxGenerations: state.setMaxGenerations,
        commitTreeSearchParams: state.commitTreeSearchParams,
        setExpandedUnionIds: state.setExpandedUnionIds,
      });
      pendingFocusPersonIdRef.current = person.id;
      state.setSelectedPersonId(person.id);
      setFocusRequestSeq((seq) => seq + 1);
      setLiveAnnouncement(`Focused ${person.full_name} and centered them in the tree.`);
    },
    [searchParams, state]
  );

  const handleSelectAnchorPerson = useCallback(
    (person: Person): void => {
      if (!bundle) {
        return;
      }
      const { nextBranchFilter, clearedBranch } = resolveAnchorBranchFilter({
        anchorPerson: person,
        currentBranchFilter: state.branchFilter,
        defaultBranchId: state.defaultBranchId,
        peopleById: state.fullPeopleById,
        kinship: bundle.kinship,
      });
      if (clearedBranch) {
        state.setBranchFilter(nextBranchFilter);
      }
      state.setMode('spine');
      state.setExpandedUnionIds(new Set());
      setMobileSearchOpen(false);
      state.commitTreeSearchParams({
        anchorSlug: person.slug,
        mode: 'spine',
        ...(clearedBranch ? { branch: nextBranchFilter } : {}),
      });
      pendingFocusPersonIdRef.current = person.id;
      pendingAnimateRef.current = true;
      setFocusRequestSeq((seq) => seq + 1);
      setLiveAnnouncement(
        clearedBranch
          ? `Switched to All Branches and traced ancestors from ${person.full_name}.`
          : `Tracing direct ancestors from ${person.full_name}.`
      );
    },
    [bundle, state, setMobileSearchOpen]
  );

  const handleResetAnchor = useCallback((): void => {
    state.commitTreeSearchParams({ anchorSlug: null });
    state.setExpandedUnionIds(new Set());
    setLiveAnnouncement('Reset direct line anchor to archive default.');
  }, [state.commitTreeSearchParams, state.setExpandedUnionIds]);

  const handleMaxGenerationsChange = useCallback(
    (nextDepth: number | null): void => {
      state.setMaxGenerations(nextDepth);
      state.setExpandedUnionIds(new Set());
      state.commitTreeSearchParams({ maxGenerations: nextDepth });
      setLiveAnnouncement(
        nextDepth === null ? 'Showing all generations.' : `Filtered tree depth to ${nextDepth} generations.`
      );
    },
    [state.setMaxGenerations, state.setExpandedUnionIds, state.commitTreeSearchParams]
  );

  const handleBranchFilterChange = useCallback(
    (nextBranch: string): void => {
      let clearedAnchor = false;
      if (bundle && nextBranch !== 'all' && state.activeAnchorPerson) {
        const { clearedBranch } = resolveAnchorBranchFilter({
          anchorPerson: state.activeAnchorPerson,
          currentBranchFilter: nextBranch,
          defaultBranchId: state.defaultBranchId,
          peopleById: state.fullPeopleById,
          kinship: bundle.kinship,
        });
        if (clearedBranch) {
          clearedAnchor = true;
          setLiveAnnouncement(
            `Cleared custom anchor ${state.activeAnchorPerson.full_name} because their lineage spans another branch.`
          );
        }
      }
      appliedFocusSlugRef.current = null;
      pendingUrlFocusClearRef.current = Boolean(searchParams.get('focus')?.trim());
      state.setBranchFilter(nextBranch);
      state.setSelectedPersonId(null);
      setDrawerFocusRequestSeq(0);
      state.setExpandedUnionIds(new Set());
      state.commitTreeSearchParams({
        branch: nextBranch,
        focusSlug: null,
        ...(clearedAnchor ? { anchorSlug: null } : {}),
      });
      setMobileSearchOpen(false);
    },
    [bundle, searchParams, state, setMobileSearchOpen]
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: focusRequestSeq is an intentional re-centering trigger
  useLayoutEffect(() => {
    reconcileTreeViewportLayout({
      bundle,
      activeAnchorPerson: state.activeAnchorPerson,
      defaultBranchId: state.defaultBranchId,
      fullPeopleById: state.fullPeopleById,
      searchParams,
      branchFilter: state.branchFilter,
      mode: state.mode,
      maxGenerations: state.maxGenerations,
      model: state.model,
      surface: state.surface,
      expandedUnionIds: state.expandedUnionIds,
      diagramLayout: state.diagramLayout,
      appliedFocusSlugRef,
      pendingUrlFocusClearRef,
      pendingFocusPersonIdRef,
      pendingAnimateRef,
      prevAnchorIdRef,
      lastFitKeyRef,
      setBranchFilter: state.setBranchFilter,
      setMode: state.setMode,
      setSelectedPersonId: state.setSelectedPersonId,
      setExpandedUnionIds: state.setExpandedUnionIds,
      handleFocusAndCenterPerson,
      centerDiagramOnPerson: viewport.centerDiagramOnPerson,
      scrollRollToPerson: viewport.scrollRollToPerson,
      applyInitialViewport: viewport.applyInitialViewport,
    });
  }, [
    bundle,
    searchParams,
    state,
    focusRequestSeq,
    viewport.centerDiagramOnPerson,
    viewport.scrollRollToPerson,
    handleFocusAndCenterPerson,
    viewport.applyInitialViewport,
  ]);

  useEffect(() => {
    if (!isReady || state.surface !== 'diagram' || !containerRef.current) {
      return undefined;
    }
    return attachTreeBackgroundClickListener(containerRef.current, didDragMoveRef, () => {
      appliedFocusSlugRef.current = null;
      pendingUrlFocusClearRef.current = Boolean(searchParams.get('focus')?.trim());
      state.setSelectedPersonId(null);
      state.commitTreeSearchParams({ focusSlug: null });
      setDrawerFocusRequestSeq(0);
    });
  }, [
    isReady,
    searchParams,
    state.surface,
    state.setSelectedPersonId,
    state.commitTreeSearchParams,
    containerRef,
    didDragMoveRef,
  ]);

  return {
    liveAnnouncement,
    drawerFocusRequestSeq,
    handleClearFocus,
    handleToggleUnionSiblings,
    handleSelectPerson,
    handleFocusAndCenterPerson,
    handleSelectAnchorPerson,
    handleResetAnchor,
    handleMaxGenerationsChange,
    handleBranchFilterChange,
  };
}
