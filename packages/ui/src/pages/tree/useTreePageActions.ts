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
  const {
    activeAnchorPerson,
    branchFilter,
    commitTreeSearchParams,
    hasPendingSearchCommits,
    defaultBranchId,
    diagramLayout,
    expandedUnionIds,
    fullPeopleById,
    kinshipPath,
    maxGenerations,
    mode,
    model,
    selectedPersonId,
    setBranchFilter,
    setExpandedUnionIds,
    setMaxGenerations,
    setMode,
    setSelectedPersonId,
    surface,
  } = state;

  const [liveAnnouncement, setLiveAnnouncement] = useState<string>('');
  const [focusRequestSeq, setFocusRequestSeq] = useState<number>(0);
  const [drawerFocusRequestSeq, setDrawerFocusRequestSeq] = useState<number>(0);

  const appliedFocusSlugRef = useRef<string | null>(null);
  const pendingFocusPersonIdRef = useRef<string | null>(null);
  const pendingAnimateRef = useRef<boolean>(false);
  const prevAnchorIdRef = useRef<string | null>(null);
  const lastFitKeyRef = useRef<string | null>(null);
  const lastFocusedNodeRef = useRef<Element | null>(null);
  const surfaceRef = useRef(surface);
  const expandedUnionIdsRef = useRef<ReadonlySet<string>>(expandedUnionIds);
  const onboardingRef = useRef<OnboardingContextValue | null>(onboarding);

  useLayoutEffect(() => {
    surfaceRef.current = surface;
    expandedUnionIdsRef.current = expandedUnionIds;
    onboardingRef.current = onboarding;
  }, [surface, expandedUnionIds, onboarding]);

  useEffect(() => {
    document.documentElement.classList.toggle('tree-viewport-lock', surface === 'diagram');
    return (): void => {
      document.documentElement.classList.remove('tree-viewport-lock');
    };
  }, [surface]);

  const handleClearFocus = useCallback((): void => {
    appliedFocusSlugRef.current = null;
    setSelectedPersonId(null);
    commitTreeSearchParams({ focusSlug: null });
    setDrawerFocusRequestSeq(0);
    setLiveAnnouncement('Lineage focus cleared.');
    const prev = lastFocusedNodeRef.current;
    if (prev?.isConnected && typeof (prev as HTMLElement).focus === 'function') {
      (prev as HTMLElement).focus();
    }
    lastFocusedNodeRef.current = null;
  }, [setSelectedPersonId, commitTreeSearchParams]);

  const handleClearKinshipPath = useCallback((): void => {
    commitTreeSearchParams({ kinshipPath: null });
    setLiveAnnouncement('Kinship path highlight cleared.');
  }, [commitTreeSearchParams]);

  useEffect(() => {
    if (!selectedPersonId || createPersonOpen || wallPrintOpen) {
      return undefined;
    }
    return attachTreeEscapeListener(handleClearFocus);
  }, [selectedPersonId, createPersonOpen, wallPrintOpen, handleClearFocus]);

  const handleToggleUnionSiblings = useCallback(
    (unionId: string): void => {
      const wasExpanded = expandedUnionIdsRef.current.has(unionId);
      setExpandedUnionIds((prev) => {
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
    [setExpandedUnionIds]
  );

  const handleSelectPerson = useCallback(
    (person: Person, fromKeyboard = false): void => {
      if (surfaceRef.current === 'diagram' && !fromKeyboard && didDragMoveRef.current) {
        return;
      }
      if (typeof document !== 'undefined' && document.activeElement) {
        lastFocusedNodeRef.current = document.activeElement;
      }
      setSelectedPersonId(person.id);
      if (isUrlSerializableFocusPerson(person)) {
        appliedFocusSlugRef.current = person.slug;
        commitTreeSearchParams({ focusSlug: person.slug });
      } else {
        appliedFocusSlugRef.current = null;
        commitTreeSearchParams({ focusSlug: null });
      }
      if (fromKeyboard) {
        setDrawerFocusRequestSeq((seq) => seq + 1);
      } else {
        setDrawerFocusRequestSeq(0);
      }
      onboardingRef.current?.recordSignal('tree_focus');
      setLiveAnnouncement(`Focused ${person.full_name} and traced direct lineage.`);
    },
    [setSelectedPersonId, commitTreeSearchParams, didDragMoveRef]
  );

  const handleFocusAndCenterPerson = useCallback(
    (person: Person): void => {
      if (isUrlSerializableFocusPerson(person)) {
        appliedFocusSlugRef.current = person.slug;
      } else {
        appliedFocusSlugRef.current = null;
      }
      applyTreeFocusPlan({
        person,
        model,
        branchFilter,
        defaultBranchId,
        mode,
        maxGenerations,
        setBranchFilter,
        setMode,
        setMaxGenerations,
        commitTreeSearchParams,
        setExpandedUnionIds,
      });
      pendingFocusPersonIdRef.current = person.id;
      setSelectedPersonId(person.id);
      setFocusRequestSeq((seq) => seq + 1);
      setLiveAnnouncement(`Focused ${person.full_name} and centered them in the tree.`);
    },
    [
      model,
      branchFilter,
      defaultBranchId,
      mode,
      maxGenerations,
      setBranchFilter,
      setMode,
      setMaxGenerations,
      commitTreeSearchParams,
      setExpandedUnionIds,
      setSelectedPersonId,
    ]
  );

  const handleSelectAnchorPerson = useCallback(
    (person: Person): void => {
      if (!bundle) {
        return;
      }
      const { nextBranchFilter, clearedBranch } = resolveAnchorBranchFilter({
        anchorPerson: person,
        currentBranchFilter: branchFilter,
        defaultBranchId,
        peopleById: fullPeopleById,
        kinship: bundle.kinship,
      });
      if (clearedBranch) {
        setBranchFilter(nextBranchFilter);
      }
      setMode('full');
      setExpandedUnionIds(new Set());
      setMobileSearchOpen(false);
      commitTreeSearchParams({
        anchorSlug: person.slug,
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
    [
      bundle,
      branchFilter,
      defaultBranchId,
      fullPeopleById,
      setBranchFilter,
      setMode,
      setExpandedUnionIds,
      commitTreeSearchParams,
      setMobileSearchOpen,
    ]
  );

  const handleResetAnchor = useCallback((): void => {
    commitTreeSearchParams({ anchorSlug: null });
    setExpandedUnionIds(new Set());
    setLiveAnnouncement('Reset direct line anchor to archive default.');
  }, [commitTreeSearchParams, setExpandedUnionIds]);

  const handleBranchFilterChange = useCallback(
    (nextBranch: string): void => {
      let clearedAnchor = false;
      if (bundle && nextBranch !== 'all' && activeAnchorPerson) {
        const { clearedBranch } = resolveAnchorBranchFilter({
          anchorPerson: activeAnchorPerson,
          currentBranchFilter: nextBranch,
          defaultBranchId,
          peopleById: fullPeopleById,
          kinship: bundle.kinship,
        });
        if (clearedBranch) {
          clearedAnchor = true;
          setLiveAnnouncement(
            `Cleared custom anchor ${activeAnchorPerson.full_name} because their lineage spans another branch.`
          );
        }
      }
      appliedFocusSlugRef.current = null;
      setBranchFilter(nextBranch);
      setSelectedPersonId(null);
      setDrawerFocusRequestSeq(0);
      setExpandedUnionIds(new Set());
      commitTreeSearchParams({
        branch: nextBranch,
        focusSlug: null,
        ...(clearedAnchor ? { anchorSlug: null } : {}),
      });
      setMobileSearchOpen(false);
    },
    [
      bundle,
      activeAnchorPerson,
      defaultBranchId,
      fullPeopleById,
      setBranchFilter,
      setSelectedPersonId,
      setExpandedUnionIds,
      commitTreeSearchParams,
      setMobileSearchOpen,
    ]
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: focusRequestSeq is an intentional re-centering trigger
  useLayoutEffect(() => {
    reconcileTreeViewportLayout({
      bundle,
      activeAnchorPerson,
      defaultBranchId,
      fullPeopleById,
      searchParams,
      branchFilter,
      mode,
      maxGenerations,
      model,
      surface,
      expandedUnionIds,
      diagramLayout,
      appliedFocusSlugRef,
      hasPendingSearchCommits,
      pendingFocusPersonIdRef,
      pendingAnimateRef,
      prevAnchorIdRef,
      lastFitKeyRef,
      setBranchFilter,
      setMode,
      setSelectedPersonId,
      setExpandedUnionIds,
      handleFocusAndCenterPerson,
      centerDiagramOnPerson: viewport.centerDiagramOnPerson,
      applyInitialViewport: viewport.applyInitialViewport,
    });
  }, [
    bundle,
    searchParams,
    activeAnchorPerson,
    defaultBranchId,
    fullPeopleById,
    branchFilter,
    mode,
    maxGenerations,
    model,
    surface,
    expandedUnionIds,
    diagramLayout,
    setBranchFilter,
    setMode,
    setSelectedPersonId,
    setExpandedUnionIds,
    focusRequestSeq,
    viewport.centerDiagramOnPerson,
    handleFocusAndCenterPerson,
    hasPendingSearchCommits,
    viewport.applyInitialViewport,
  ]);

  useEffect(() => {
    if (!bundle || !kinshipPath) {
      return;
    }
    if (branchFilter !== 'all' && kinshipPath.hasPersonOutsideModel) {
      setBranchFilter('all');
      return;
    }
    const missingCollapsed = kinshipPath.collapsedUnionIds.filter((uid) => !expandedUnionIds.has(uid));
    if (missingCollapsed.length > 0) {
      setExpandedUnionIds((prev) => new Set([...prev, ...missingCollapsed]));
    }
  }, [bundle, kinshipPath, branchFilter, expandedUnionIds, setBranchFilter, setExpandedUnionIds]);

  useEffect(() => {
    if (!isReady || surface !== 'diagram' || !containerRef.current) {
      return undefined;
    }
    return attachTreeBackgroundClickListener(containerRef.current, didDragMoveRef, () => {
      appliedFocusSlugRef.current = null;
      setSelectedPersonId(null);
      commitTreeSearchParams({ focusSlug: null });
      setDrawerFocusRequestSeq(0);
    });
  }, [isReady, surface, setSelectedPersonId, commitTreeSearchParams, containerRef, didDragMoveRef]);

  return {
    liveAnnouncement,
    drawerFocusRequestSeq,
    handleClearFocus,
    handleClearKinshipPath,
    handleToggleUnionSiblings,
    handleSelectPerson,
    handleFocusAndCenterPerson,
    handleSelectAnchorPerson,
    handleResetAnchor,
    handleBranchFilterChange,
  };
}
