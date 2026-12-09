import type { BranchConfig, Person } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { TreeLineageMode, TreeSearchCandidate, TreeViewSurface } from '../../lib/archivalTreeModel.js';
import { cx } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import treeToolbarStyles from './TreeToolbar.module.css';
import {
  countActiveToolbarFilters,
  TreeToolbarFiltersPanel,
  TreeToolbarPrimaryBar,
} from './TreeToolbarParts.js';

export interface TreeToolbarProps {
  readonly shellRef?: React.RefObject<HTMLDivElement | null>;
  readonly populatedBranches: readonly BranchConfig[];
  readonly branchCounts: Readonly<Record<string, number>>;
  readonly branchFilter: string;
  readonly onBranchFilterChange: (nextBranch: string) => void;
  readonly showDirectToggle: boolean;
  readonly mode: TreeLineageMode;
  readonly activeCount: number;
  readonly onModeChange: (nextMode: TreeLineageMode) => void;
  readonly surface: TreeViewSurface;
  readonly onSurfaceChange: (nextSurface: TreeViewSurface) => void;
  readonly searchQuery: string;
  readonly onSearchQueryChange: (nextQuery: string) => void;
  readonly searchCandidates: readonly TreeSearchCandidate[];
  readonly onSelectSearchPerson: (person: Person) => void;
  readonly mobileSearchOpen: boolean;
  readonly onMobileSearchOpenChange: (open: boolean) => void;
  readonly canEdit: boolean;
  readonly onAddPerson: () => void;
  readonly onOpenWallPrint?: () => void;
  readonly activeAnchor?: Person | null;
  readonly anchorQuery?: string;
  readonly onAnchorQueryChange?: (nextQuery: string) => void;
  readonly anchorCandidates?: readonly TreeSearchCandidate[];
  readonly onSelectAnchor?: (person: Person) => void;
  readonly onResetAnchor?: () => void;
  readonly maxGenerations?: number | null;
  readonly onMaxGenerationsChange?: (nextDepth: number | null) => void;
  readonly sharePageTitle?: string | undefined;
  readonly shareIsLiving?: boolean | undefined;
}

const EMPTY_ANCHOR_CANDIDATES: readonly TreeSearchCandidate[] = [];

export const TreeToolbar: React.FC<TreeToolbarProps> = ({
  shellRef,
  populatedBranches,
  branchCounts,
  branchFilter,
  onBranchFilterChange,
  showDirectToggle,
  mode,
  activeCount,
  onModeChange,
  surface,
  onSurfaceChange,
  searchQuery,
  onSearchQueryChange,
  searchCandidates,
  onSelectSearchPerson,
  mobileSearchOpen,
  onMobileSearchOpenChange,
  canEdit,
  onAddPerson,
  onOpenWallPrint,
  activeAnchor = null,
  anchorQuery = '',
  onAnchorQueryChange,
  anchorCandidates = EMPTY_ANCHOR_CANDIDATES,
  onSelectAnchor,
  onResetAnchor,
  maxGenerations = null,
  onMaxGenerationsChange,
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

  const isLoomSurface = surface === 'loom';
  const showScopeControls = showDirectToggle && !isLoomSurface;
  const showAnchorPicker = !isLoomSurface && Boolean(onSelectAnchor && onAnchorQueryChange && onResetAnchor);

  const activeFilterCount = countActiveToolbarFilters({
    branchFilter,
    showAnchorPicker,
    activeAnchor,
    maxGenerations,
    searchQuery,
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
          showScopeControls={showScopeControls}
          mode={mode}
          activeCount={activeCount}
          onSelectMode={(nextMode) => {
            setMobileFiltersOpen(false);
            onModeChange(nextMode);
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
          isLoomSurface={isLoomSurface}
          onCloseMobileFiltersToTrigger={closeMobileFiltersToTrigger}
          onCloseMobileFilters={closeMobileFilters}
          searchQuery={searchQuery}
          onSearchQueryChange={onSearchQueryChange}
          searchCandidates={searchCandidates}
          onSelectSearchPerson={onSelectSearchPerson}
          mobileSearchOpen={mobileSearchOpen}
          onMobileSearchOpenChange={onMobileSearchOpenChange}
          onDesktopSearchOpenChange={setDesktopSearchOpen}
          populatedBranches={populatedBranches}
          branchCounts={branchCounts}
          branchFilter={branchFilter}
          onBranchFilterChange={onBranchFilterChange}
          showAnchorPicker={showAnchorPicker}
          activeAnchor={activeAnchor}
          anchorQuery={anchorQuery}
          onAnchorQueryChange={onAnchorQueryChange}
          anchorCandidates={anchorCandidates}
          onSelectAnchor={onSelectAnchor}
          onResetAnchor={onResetAnchor}
          maxGenerations={maxGenerations}
          onMaxGenerationsChange={onMaxGenerationsChange}
          onAnchorPopoverOpenChange={setAnchorPopoverOpen}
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
