import type { BranchConfig, Person } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  type ArchivalTreeModel,
  searchTreePeople,
  type TreeSearchCandidate,
  type TreeViewSurface,
} from '../../lib/archivalTreeModel.js';
import { cx } from '../../lib/cx.js';
import type { FanLayoutMode, TreeColorMode } from '../../lib/tree/types.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import treeToolbarStyles from './TreeToolbar.module.css';
import {
  countActiveToolbarFilters,
  TreeToolbarFiltersPanel,
  TreeToolbarPrimaryBar,
} from './TreeToolbarParts.js';

export interface TreeToolbarSearchContext {
  readonly people: readonly Person[];
  readonly buildMode: 'public' | 'private';
  readonly model: ArchivalTreeModel;
  readonly defaultBranchId: string;
  readonly branchLabelsById: ReadonlyMap<string, string>;
}

export interface TreeToolbarProps {
  readonly shellRef?: React.RefObject<HTMLDivElement | null>;
  readonly populatedBranches: readonly BranchConfig[];
  readonly branchCounts: Readonly<Record<string, number>>;
  readonly branchFilter: string;
  readonly onBranchFilterChange: (nextBranch: string) => void;
  readonly surface: TreeViewSurface;
  readonly onSurfaceChange: (nextSurface: TreeViewSurface) => void;
  readonly searchQuery?: string | undefined;
  readonly onSearchQueryChange?: ((nextQuery: string) => void) | undefined;
  readonly searchCandidates?: readonly TreeSearchCandidate[] | undefined;
  readonly searchContext?: TreeToolbarSearchContext | undefined;
  readonly onSelectSearchPerson: (person: Person) => void;
  readonly mobileSearchOpen: boolean;
  readonly onMobileSearchOpenChange: (open: boolean) => void;
  readonly canEdit: boolean;
  readonly onAddPerson: () => void;
  readonly onOpenWallPrint?: () => void;
  readonly activeAnchor?: Person | null;
  readonly anchorQuery?: string | undefined;
  readonly onAnchorQueryChange?: ((nextQuery: string) => void) | undefined;
  readonly anchorCandidates?: readonly TreeSearchCandidate[] | undefined;
  readonly onSelectAnchor?: (person: Person) => void;
  readonly onResetAnchor?: () => void;
  readonly colorMode?: TreeColorMode | undefined;
  readonly onColorModeChange?: ((nextMode: TreeColorMode) => void) | undefined;
  readonly showResearchClues?: boolean | undefined;
  readonly onShowResearchCluesChange?: ((next: boolean) => void) | undefined;
  readonly fanLayoutMode?: FanLayoutMode | undefined;
  readonly onFanLayoutModeChange?: ((nextMode: FanLayoutMode) => void) | undefined;
  readonly fanMaxGenerations?: number | undefined;
  readonly onFanMaxGenerationsChange?: ((nextDepth: number) => void) | undefined;
  readonly sharePageTitle?: string | undefined;
  readonly shareIsLiving?: boolean | undefined;
}

const EMPTY_SEARCH_CANDIDATES: readonly TreeSearchCandidate[] = [];

function useTreeToolbarSearch(params: {
  readonly searchQueryProp?: string | undefined;
  readonly onSearchQueryChangeProp?: ((nextQuery: string) => void) | undefined;
  readonly searchCandidatesProp?: readonly TreeSearchCandidate[] | undefined;
  readonly anchorQueryProp?: string | undefined;
  readonly onAnchorQueryChangeProp?: ((nextQuery: string) => void) | undefined;
  readonly anchorCandidatesProp?: readonly TreeSearchCandidate[] | undefined;
  readonly searchContext?: TreeToolbarSearchContext | undefined;
  readonly branchFilter: string;
  readonly isFanSurface: boolean;
  readonly isSearchActive: boolean;
  readonly isAnchorActive: boolean;
}) {
  const {
    searchQueryProp,
    onSearchQueryChangeProp,
    searchCandidatesProp,
    anchorQueryProp,
    onAnchorQueryChangeProp,
    anchorCandidatesProp,
    searchContext,
    branchFilter,
    isFanSurface,
    isSearchActive,
    isAnchorActive,
  } = params;

  const [localSearchQuery, setLocalSearchQuery] = useState<string>('');
  const [localAnchorQuery, setLocalAnchorQuery] = useState<string>('');

  const isSearchControlled = searchQueryProp !== undefined;
  const effectiveSearchQuery = isSearchControlled ? searchQueryProp : localSearchQuery;
  const handleSearchQueryChange = useCallback(
    (nextQuery: string): void => {
      if (!isSearchControlled) {
        setLocalSearchQuery(nextQuery);
      }
      onSearchQueryChangeProp?.(nextQuery);
    },
    [isSearchControlled, onSearchQueryChangeProp]
  );

  const isAnchorControlled = anchorQueryProp !== undefined;
  const effectiveAnchorQuery = isAnchorControlled ? anchorQueryProp : localAnchorQuery;
  const handleAnchorQueryChange = useCallback(
    (nextQuery: string): void => {
      if (!isAnchorControlled) {
        setLocalAnchorQuery(nextQuery);
      }
      onAnchorQueryChangeProp?.(nextQuery);
    },
    [isAnchorControlled, onAnchorQueryChangeProp]
  );

  const computedSearchCandidates = useMemo(() => {
    if (
      searchCandidatesProp !== undefined ||
      isFanSurface ||
      !searchContext ||
      (!isSearchActive && effectiveSearchQuery.length === 0)
    ) {
      return EMPTY_SEARCH_CANDIDATES;
    }
    return searchTreePeople({
      query: effectiveSearchQuery,
      people: searchContext.people,
      buildMode: searchContext.buildMode,
      model: searchContext.model,
      branchFilter,
      defaultBranchId: searchContext.defaultBranchId,
      branchLabelsById: searchContext.branchLabelsById,
      limit: 10,
    });
  }, [searchCandidatesProp, isFanSurface, searchContext, isSearchActive, effectiveSearchQuery, branchFilter]);

  const computedAnchorCandidates = useMemo(() => {
    if (
      anchorCandidatesProp !== undefined ||
      !isFanSurface ||
      !searchContext ||
      (!isAnchorActive && effectiveAnchorQuery.length === 0)
    ) {
      return EMPTY_SEARCH_CANDIDATES;
    }
    return searchTreePeople({
      query: effectiveAnchorQuery,
      people: searchContext.people,
      buildMode: searchContext.buildMode,
      model: searchContext.model,
      branchFilter: 'all',
      defaultBranchId: searchContext.defaultBranchId,
      branchLabelsById: searchContext.branchLabelsById,
      limit: 12,
      rankingMode: 'anchor',
    });
  }, [anchorCandidatesProp, isFanSurface, searchContext, isAnchorActive, effectiveAnchorQuery]);

  return {
    effectiveSearchQuery,
    handleSearchQueryChange,
    effectiveSearchCandidates: searchCandidatesProp ?? computedSearchCandidates,
    effectiveAnchorQuery,
    handleAnchorQueryChange: onAnchorQueryChangeProp || searchContext ? handleAnchorQueryChange : undefined,
    effectiveAnchorCandidates: anchorCandidatesProp ?? computedAnchorCandidates,
  };
}

export const TreeToolbar: React.FC<TreeToolbarProps> = ({
  shellRef,
  populatedBranches,
  branchCounts,
  branchFilter,
  onBranchFilterChange,
  surface,
  onSurfaceChange,
  searchQuery,
  onSearchQueryChange,
  searchCandidates,
  searchContext,
  onSelectSearchPerson,
  mobileSearchOpen,
  onMobileSearchOpenChange,
  canEdit,
  onAddPerson,
  onOpenWallPrint,
  activeAnchor = null,
  anchorQuery,
  onAnchorQueryChange,
  anchorCandidates,
  onSelectAnchor,
  onResetAnchor,
  colorMode = 'branch',
  onColorModeChange,
  showResearchClues = false,
  onShowResearchCluesChange,
  fanLayoutMode = 'ahnentafel',
  onFanLayoutModeChange,
  fanMaxGenerations,
  onFanMaxGenerationsChange,
  sharePageTitle,
  shareIsLiving = false,
}) => {
  const filtersPanelId = useId();
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [desktopSearchOpen, setDesktopSearchOpen] = useState(false);
  const [anchorPopoverOpen, setAnchorPopoverOpen] = useState(false);
  const localShellRef = useRef<HTMLDivElement | null>(null);
  const filtersTriggerRef = useRef<HTMLButtonElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);

  const assignShellRef = useCallback(
    (node: HTMLDivElement | null): void => {
      localShellRef.current = node;
      if (shellRef) {
        shellRef.current = node;
      }
    },
    [shellRef]
  );

  const isFanSurface = surface === 'fan';
  const {
    effectiveSearchQuery,
    handleSearchQueryChange,
    effectiveSearchCandidates,
    effectiveAnchorQuery,
    handleAnchorQueryChange,
    effectiveAnchorCandidates,
  } = useTreeToolbarSearch({
    searchQueryProp: searchQuery,
    onSearchQueryChangeProp: onSearchQueryChange,
    searchCandidatesProp: searchCandidates,
    anchorQueryProp: anchorQuery,
    onAnchorQueryChangeProp: onAnchorQueryChange,
    anchorCandidatesProp: anchorCandidates,
    searchContext,
    branchFilter,
    isFanSurface,
    isSearchActive: desktopSearchOpen || mobileSearchOpen,
    isAnchorActive: anchorPopoverOpen,
  });

  // Focal person picker is dedicated to the secondary Fan chart view so Tree view stays uncluttered
  const showFocalPicker = isFanSurface && Boolean(onSelectAnchor && handleAnchorQueryChange && onResetAnchor);

  const activeFilterCount = countActiveToolbarFilters({
    branchFilter: isFanSurface ? 'all' : branchFilter,
    showAnchorPicker: showFocalPicker,
    activeAnchor,
    searchQuery: isFanSurface ? '' : effectiveSearchQuery,
    colorMode,
    showResearchClues,
    fanLayoutMode,
    isFanSurface,
  });

  const hasOpenPopover = mobileFiltersOpen || mobileSearchOpen || desktopSearchOpen || anchorPopoverOpen;

  useEffect(() => {
    if (!mobileFiltersOpen) {
      return undefined;
    }
    const onPointerDown = (e: MouseEvent): void => {
      if (e.target instanceof Node && backdropRef.current?.contains(e.target)) {
        return;
      }
      if (localShellRef.current && e.target instanceof Node && !localShellRef.current.contains(e.target)) {
        setMobileFiltersOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMobileFiltersOpen(false);
        filtersTriggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return (): void => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [mobileFiltersOpen]);

  const closeMobileFilters = (): void => {
    setMobileFiltersOpen(false);
  };

  const closeMobileFiltersToTrigger = (): void => {
    setMobileFiltersOpen(false);
    filtersTriggerRef.current?.focus();
  };

  return (
    <div
      ref={assignShellRef}
      className={cx(
        treeToolbarStyles,
        `tree-toolbar-shell${mobileFiltersOpen ? ' is-filters-open' : ''}${hasOpenPopover ? ' is-popover-open' : ''}`
      )}
    >
      <div
        className={cx(treeToolbarStyles, 'tree-toolbar')}
        role="toolbar"
        aria-label={KINLOOM_VOCABULARY.tree.toolbarAria}
      >
        <TreeToolbarPrimaryBar
          surface={surface}
          onSelectSurface={(nextSurface) => {
            setMobileFiltersOpen(false);
            onSurfaceChange(nextSurface);
          }}
          filtersTriggerRef={filtersTriggerRef}
          mobileFiltersOpen={mobileFiltersOpen}
          activeFilterCount={activeFilterCount}
          filtersPanelId={filtersPanelId}
          onToggleMobileFilters={() => {
            setMobileFiltersOpen((prev) => !prev);
          }}
        />

        {mobileFiltersOpen &&
          typeof document !== 'undefined' &&
          createPortal(
            <div
              ref={backdropRef}
              className={cx(treeToolbarStyles, 'tree-filters-backdrop')}
              aria-hidden="true"
              onClick={closeMobileFiltersToTrigger}
            />,
            document.body
          )}

        <TreeToolbarFiltersPanel
          filtersPanelId={filtersPanelId}
          mobileFiltersOpen={mobileFiltersOpen}
          isFanSurface={isFanSurface}
          onCloseMobileFiltersToTrigger={closeMobileFiltersToTrigger}
          onCloseMobileFilters={closeMobileFilters}
          searchQuery={effectiveSearchQuery}
          onSearchQueryChange={handleSearchQueryChange}
          searchCandidates={effectiveSearchCandidates}
          onSelectSearchPerson={onSelectSearchPerson}
          mobileSearchOpen={mobileSearchOpen}
          onMobileSearchOpenChange={onMobileSearchOpenChange}
          onDesktopSearchOpenChange={setDesktopSearchOpen}
          populatedBranches={populatedBranches}
          branchCounts={branchCounts}
          branchFilter={branchFilter}
          onBranchFilterChange={onBranchFilterChange}
          showFocalPicker={showFocalPicker}
          activeAnchor={activeAnchor}
          anchorQuery={effectiveAnchorQuery}
          onAnchorQueryChange={handleAnchorQueryChange}
          anchorCandidates={effectiveAnchorCandidates}
          onSelectAnchor={onSelectAnchor}
          onResetAnchor={onResetAnchor}
          onAnchorPopoverOpenChange={setAnchorPopoverOpen}
          colorMode={colorMode}
          onColorModeChange={onColorModeChange}
          showResearchClues={showResearchClues}
          onShowResearchCluesChange={onShowResearchCluesChange}
          fanLayoutMode={fanLayoutMode}
          onFanLayoutModeChange={onFanLayoutModeChange}
          fanMaxGenerations={fanMaxGenerations}
          onFanMaxGenerationsChange={onFanMaxGenerationsChange}
          onOpenWallPrint={onOpenWallPrint}
          sharePageTitle={sharePageTitle}
          shareIsLiving={shareIsLiving}
          canEdit={canEdit}
          onAddPerson={onAddPerson}
        />
      </div>
    </div>
  );
};
