import type { ArchiveBundle, Person } from '@kinloom/core';
import type React from 'react';
import type {
  ArchivalDiagramLayout,
  ArchivalTreeModel,
  TreeLineageMode,
  TreeViewSurface,
} from '../../lib/archivalTreeModel.js';
import {
  findCollapsedUnionForPerson,
  isRedactedLivingPlaceholder,
  resolveAnchorBranchFilter,
  resolveTreeFocusPlan,
} from '../../lib/archivalTreeModel.js';
import type { TreeSearchParamsPatch } from './treePageHelpers.js';

export const TREE_INTERACTIVE_SELECTOR =
  'button, a, select, input, .tree-toolbar, .tree-toolbar-shell, .tree-search-popover, .tree-anchor-picker, .tree-anchor-popover, .tree-popover, .tree-controls, .tree-minimap, .tree-node-card, .tree-diagram-sibling-btn';

export function isUrlSerializableFocusPerson(person: Person): boolean {
  return !(person.is_living || isRedactedLivingPlaceholder(person));
}

export function attachTreeBackgroundClickListener(
  container: HTMLElement,
  didDragMoveRef: React.RefObject<boolean>,
  onClearSelection: () => void
): () => void {
  const onBackgroundClick = (e: MouseEvent): void => {
    if (e.target instanceof Element && e.target.closest(TREE_INTERACTIVE_SELECTOR)) {
      return;
    }
    if (!didDragMoveRef.current) {
      onClearSelection();
    }
  };
  container.addEventListener('click', onBackgroundClick);
  return (): void => {
    container.removeEventListener('click', onBackgroundClick);
  };
}

export function attachTreeEscapeListener(onClearSelection: () => void): () => void {
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      onClearSelection();
    }
  };
  window.addEventListener('keydown', onKeyDown);
  return (): void => {
    window.removeEventListener('keydown', onKeyDown);
  };
}

export interface ApplyFocusPlanParams {
  readonly person: Person;
  readonly model: ArchivalTreeModel;
  readonly branchFilter: string;
  readonly defaultBranchId: string;
  readonly mode: TreeLineageMode;
  readonly maxGenerations: number | null;
  readonly setBranchFilter: (next: string) => void;
  readonly setMode: (next: TreeLineageMode) => void;
  readonly setMaxGenerations: (next: number | null) => void;
  readonly commitTreeSearchParams: (patch: TreeSearchParamsPatch) => void;
  readonly setExpandedUnionIds: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>;
}

export function applyTreeFocusPlan(params: ApplyFocusPlanParams): void {
  const {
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
  } = params;

  const plan = resolveTreeFocusPlan({
    person,
    model,
    currentBranchFilter: branchFilter,
    defaultBranchId,
    currentMode: model.effectiveMode,
  });

  if (plan.nextBranchFilter !== branchFilter) {
    setBranchFilter(plan.nextBranchFilter);
  }
  if (plan.nextMode !== mode) {
    setMode(plan.nextMode);
  }

  let clearMaxGenerations = false;
  if (maxGenerations !== null) {
    const targetGen = model.genByPersonId.get(person.id);
    const visibleGenSet = new Set(model.generations.map((g) => g.gen));
    if (targetGen !== undefined && !visibleGenSet.has(targetGen)) {
      setMaxGenerations(null);
      clearMaxGenerations = true;
    }
  }

  commitTreeSearchParams({
    branch: plan.nextBranchFilter !== branchFilter ? plan.nextBranchFilter : undefined,
    focusSlug: isUrlSerializableFocusPerson(person) ? person.slug : null,
    mode: plan.nextMode !== mode ? plan.nextMode : undefined,
    maxGenerations: clearMaxGenerations ? null : undefined,
  });

  if (plan.expandUnionIds.length > 0) {
    setExpandedUnionIds((prev) => new Set([...prev, ...plan.expandUnionIds]));
  }
}

export interface ReconcileTreeViewportParams {
  readonly bundle: ArchiveBundle | null;
  readonly activeAnchorPerson: Person | null;
  readonly defaultBranchId: string;
  readonly fullPeopleById: ReadonlyMap<string, Person>;
  readonly searchParams: URLSearchParams;
  readonly branchFilter: string;
  readonly mode: TreeLineageMode;
  readonly maxGenerations: number | null;
  readonly model: ArchivalTreeModel;
  readonly surface: TreeViewSurface;
  readonly expandedUnionIds: ReadonlySet<string>;
  readonly diagramLayout: ArchivalDiagramLayout;
  readonly appliedFocusSlugRef: React.MutableRefObject<string | null>;
  readonly pendingUrlFocusClearRef: React.MutableRefObject<boolean>;
  readonly pendingFocusPersonIdRef: React.MutableRefObject<string | null>;
  readonly pendingAnimateRef: React.MutableRefObject<boolean>;
  readonly prevAnchorIdRef: React.MutableRefObject<string | null>;
  readonly lastFitKeyRef: React.MutableRefObject<string | null>;
  readonly setBranchFilter: (next: string) => void;
  readonly setMode: (next: TreeLineageMode) => void;
  readonly setSelectedPersonId: (next: string | null) => void;
  readonly setExpandedUnionIds: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>;
  readonly handleFocusAndCenterPerson: (person: Person) => void;
  readonly centerDiagramOnPerson: (personId: string, animate: boolean) => boolean;
  readonly scrollRollToPerson: (personId: string) => boolean;
  readonly applyInitialViewport: (opts: {
    pivotPersonId: string | null;
    totalVisibleCount: number;
    generationCount: number;
  }) => void;
}

export function reconcileTreeViewportLayout(p: ReconcileTreeViewportParams): void {
  if (!p.bundle) {
    return;
  }

  if (p.activeAnchorPerson && p.branchFilter !== 'all') {
    const { nextBranchFilter, clearedBranch } = resolveAnchorBranchFilter({
      anchorPerson: p.activeAnchorPerson,
      currentBranchFilter: p.branchFilter,
      defaultBranchId: p.defaultBranchId,
      peopleById: p.fullPeopleById,
      kinship: p.bundle.kinship,
    });
    if (clearedBranch) {
      p.setBranchFilter(nextBranchFilter);
      return;
    }
  }

  const focusSlug = p.searchParams.get('focus')?.trim() || null;
  if (p.pendingUrlFocusClearRef.current) {
    if (!focusSlug) {
      p.pendingUrlFocusClearRef.current = false;
      p.appliedFocusSlugRef.current = null;
    }
  } else if (!focusSlug) {
    if (p.appliedFocusSlugRef.current !== null) {
      p.appliedFocusSlugRef.current = null;
      p.setSelectedPersonId(null);
    }
  } else if (p.appliedFocusSlugRef.current !== focusSlug) {
    const targetPerson = p.bundle.people.find(
      (person) => person.slug === focusSlug && !isRedactedLivingPlaceholder(person)
    );
    if (targetPerson) {
      p.appliedFocusSlugRef.current = focusSlug;
      p.handleFocusAndCenterPerson(targetPerson);
      return;
    }
  }

  const fitKey = `${p.branchFilter}|${p.model.effectiveMode}|${p.surface}|${p.model.anchorPersonId ?? 'default'}|${p.maxGenerations ?? 'all'}`;
  if (p.prevAnchorIdRef.current !== p.model.anchorPersonId) {
    p.prevAnchorIdRef.current = p.model.anchorPersonId;
    if (p.model.anchorPersonId !== null) {
      if (p.mode !== 'spine' && p.searchParams.get('mode') !== 'full') {
        p.setMode('spine');
        return;
      }
      if (!p.pendingFocusPersonIdRef.current) {
        p.pendingFocusPersonIdRef.current = p.model.anchorPersonId;
      }
    }
  }

  const pendingId = p.pendingFocusPersonIdRef.current;
  if (pendingId) {
    const collapsedUnion = findCollapsedUnionForPerson(pendingId, p.model);
    if (collapsedUnion && !p.expandedUnionIds.has(collapsedUnion.id)) {
      p.setExpandedUnionIds((prev) => new Set([...prev, collapsedUnion.id]));
      return;
    }
    const shouldAnimate = p.pendingAnimateRef.current || p.lastFitKeyRef.current === fitKey;
    const centered =
      p.surface === 'diagram'
        ? p.centerDiagramOnPerson(pendingId, shouldAnimate)
        : p.surface === 'roll'
          ? p.scrollRollToPerson(pendingId)
          : true;
    if (centered) {
      p.pendingFocusPersonIdRef.current = null;
      p.pendingAnimateRef.current = false;
      p.lastFitKeyRef.current = fitKey;
      return;
    }
  }

  if (p.surface === 'diagram' && p.diagramLayout.nodes.length > 0 && p.lastFitKeyRef.current !== fitKey) {
    p.lastFitKeyRef.current = fitKey;
    p.applyInitialViewport({
      pivotPersonId: p.model.pivotPersonId,
      totalVisibleCount: p.model.totalVisibleCount,
      generationCount: p.model.generations.length,
    });
  } else if (p.surface === 'roll' || p.surface === 'loom') {
    p.lastFitKeyRef.current = fitKey;
  }
}
