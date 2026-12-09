import type { BranchConfig, Person } from '@kinloom/core';
import type React from 'react';
import type { TreeLineageMode, TreeSearchCandidate, TreeViewSurface } from '../../lib/archivalTreeModel.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import { SharePageButton } from '../SharePageButton.js';
import { TreeAnchorPicker } from './TreeAnchorPicker.js';
import { TreePersonSearch } from './TreePersonSearch.js';
import treeToolbarStyles from './TreeToolbar.module.css';

export function countActiveToolbarFilters(params: {
  readonly branchFilter: string;
  readonly showAnchorPicker: boolean;
  readonly activeAnchor: Person | null;
  readonly maxGenerations: number | null;
  readonly searchQuery: string;
}): number {
  return (
    (params.branchFilter !== 'all' ? 1 : 0) +
    (params.showAnchorPicker && params.activeAnchor !== null ? 1 : 0) +
    (params.maxGenerations !== null ? 1 : 0) +
    (params.searchQuery.trim().length > 0 ? 1 : 0)
  );
}

export interface TreeToolbarPrimaryBarProps {
  readonly surface: TreeViewSurface;
  readonly onSelectSurface: (nextSurface: TreeViewSurface) => void;
  readonly showScopeControls: boolean;
  readonly mode: TreeLineageMode;
  readonly activeCount: number;
  readonly onSelectMode: (nextMode: TreeLineageMode) => void;
  readonly filtersTriggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly mobileFiltersOpen: boolean;
  readonly activeFilterCount: number;
  readonly filtersPanelId: string;
  readonly onToggleMobileFilters: () => void;
}

export const TreeToolbarPrimaryBar: React.FC<TreeToolbarPrimaryBarProps> = ({
  surface,
  onSelectSurface,
  showScopeControls,
  mode,
  activeCount,
  onSelectMode,
  filtersTriggerRef,
  mobileFiltersOpen,
  activeFilterCount,
  filtersPanelId,
  onToggleMobileFilters,
}) => (
  <div className={cx(treeToolbarStyles, 'tree-toolbar-primary-bar')}>
    <div
      className={cx(treeToolbarStyles, 'tree-segmented tree-layout-segmented')}
      role="group"
      aria-label={KINLOOM_VOCABULARY.tree.layoutGroupAria}
    >
      <button
        type="button"
        className={cx(controlStyles, `pill-btn tree-seg-btn${surface === 'roll' ? ' active' : ''}`)}
        aria-pressed={surface === 'roll'}
        onClick={() => {
          onSelectSurface('roll');
        }}
      >
        {KINLOOM_VOCABULARY.tree.listViewShort}
      </button>
      <button
        type="button"
        className={cx(controlStyles, `pill-btn tree-seg-btn${surface === 'diagram' ? ' active' : ''}`)}
        aria-pressed={surface === 'diagram'}
        onClick={() => {
          onSelectSurface('diagram');
        }}
      >
        {KINLOOM_VOCABULARY.tree.chartViewShort}
      </button>
      <button
        type="button"
        className={cx(controlStyles, `pill-btn tree-seg-btn${surface === 'loom' ? ' active' : ''}`)}
        aria-pressed={surface === 'loom'}
        onClick={() => {
          onSelectSurface('loom');
        }}
      >
        {KINLOOM_VOCABULARY.tree.loomViewShort}
      </button>
    </div>

    {showScopeControls && (
      <div
        className={cx(treeToolbarStyles, 'tree-segmented tree-scope-segmented')}
        role="group"
        aria-label={KINLOOM_VOCABULARY.tree.scopeGroupAria}
      >
        <button
          type="button"
          className={cx(controlStyles, `pill-btn tree-seg-btn${mode === 'spine' ? ' active' : ''}`)}
          aria-pressed={mode === 'spine'}
          onClick={() => {
            onSelectMode('spine');
          }}
        >
          <span>
            Direct<span className={cx(treeToolbarStyles, 'tree-seg-detail')}> Line</span>
          </span>
        </button>
        <button
          type="button"
          className={cx(controlStyles, `pill-btn tree-seg-btn${mode === 'full' ? ' active' : ''}`)}
          aria-pressed={mode === 'full'}
          onClick={() => {
            onSelectMode('full');
          }}
        >
          <span>
            Full<span className={cx(treeToolbarStyles, 'tree-seg-detail')}> Tree ({activeCount})</span>
          </span>
        </button>
      </div>
    )}

    <button
      ref={filtersTriggerRef}
      type="button"
      className={joinClasses(
        cx(controlStyles, 'pill-btn'),
        cx(
          treeToolbarStyles,
          `tree-filters-toggle-btn${mobileFiltersOpen ? ' active' : ''}${activeFilterCount > 0 ? ' has-active' : ''}`
        )
      )}
      aria-expanded={mobileFiltersOpen}
      aria-controls={filtersPanelId}
      aria-label={
        activeFilterCount > 0 ? `Filters and trace (${activeFilterCount} active)` : 'Filters and trace'
      }
      onClick={onToggleMobileFilters}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
        <path
          d="M2.5 4h11M4.5 8h7M6.5 12h3"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
      <span>Filters</span>
      {activeFilterCount > 0 && (
        <span
          className={cx(treeToolbarStyles, 'tree-filters-badge')}
          data-active-count={activeFilterCount}
          aria-hidden="true"
        >
          {activeFilterCount}
        </span>
      )}
    </button>
  </div>
);

export interface TreeToolbarFiltersPanelProps {
  readonly filtersPanelId: string;
  readonly mobileFiltersOpen: boolean;
  readonly isLoomSurface: boolean;
  readonly onCloseMobileFiltersToTrigger: () => void;
  readonly onCloseMobileFilters: () => void;
  readonly searchQuery: string;
  readonly onSearchQueryChange: (nextQuery: string) => void;
  readonly searchCandidates: readonly TreeSearchCandidate[];
  readonly onSelectSearchPerson: (person: Person) => void;
  readonly mobileSearchOpen: boolean;
  readonly onMobileSearchOpenChange: (open: boolean) => void;
  readonly onDesktopSearchOpenChange: (open: boolean) => void;
  readonly populatedBranches: readonly BranchConfig[];
  readonly branchCounts: Readonly<Record<string, number>>;
  readonly branchFilter: string;
  readonly onBranchFilterChange: (nextBranch: string) => void;
  readonly showAnchorPicker: boolean;
  readonly activeAnchor: Person | null;
  readonly anchorQuery: string;
  readonly onAnchorQueryChange?: ((nextQuery: string) => void) | undefined;
  readonly anchorCandidates: readonly TreeSearchCandidate[];
  readonly onSelectAnchor?: ((person: Person) => void) | undefined;
  readonly onResetAnchor?: (() => void) | undefined;
  readonly maxGenerations: number | null;
  readonly onMaxGenerationsChange?: ((nextDepth: number | null) => void) | undefined;
  readonly onAnchorPopoverOpenChange: (open: boolean) => void;
  readonly onOpenWallPrint?: (() => void) | undefined;
  readonly sharePageTitle?: string | undefined;
  readonly shareIsLiving?: boolean | undefined;
  readonly canEdit: boolean;
  readonly onAddPerson: () => void;
}

export const TreeToolbarFiltersPanel: React.FC<TreeToolbarFiltersPanelProps> = ({
  filtersPanelId,
  mobileFiltersOpen,
  isLoomSurface,
  onCloseMobileFiltersToTrigger,
  onCloseMobileFilters,
  searchQuery,
  onSearchQueryChange,
  searchCandidates,
  onSelectSearchPerson,
  mobileSearchOpen,
  onMobileSearchOpenChange,
  onDesktopSearchOpenChange,
  populatedBranches,
  branchCounts,
  branchFilter,
  onBranchFilterChange,
  showAnchorPicker,
  activeAnchor,
  anchorQuery,
  onAnchorQueryChange,
  anchorCandidates,
  onSelectAnchor,
  onResetAnchor,
  maxGenerations,
  onMaxGenerationsChange,
  onAnchorPopoverOpenChange,
  onOpenWallPrint,
  sharePageTitle,
  shareIsLiving = false,
  canEdit,
  onAddPerson,
}) => (
  <div
    id={filtersPanelId}
    className={cx(treeToolbarStyles, `tree-toolbar-filters-panel${mobileFiltersOpen ? ' is-open' : ''}`)}
    data-filters-open={mobileFiltersOpen ? 'true' : 'false'}
  >
    <div className={cx(treeToolbarStyles, 'tree-filters-sheet-header')}>
      <span className={cx(treeToolbarStyles, 'tree-filters-sheet-title')}>
        {isLoomSurface ? 'Filters' : 'Filters & Trace'}
      </span>
      <button
        type="button"
        className={cx(treeToolbarStyles, 'tree-filters-sheet-close')}
        aria-label="Close filters and trace"
        onClick={onCloseMobileFiltersToTrigger}
      >
        Done
      </button>
    </div>

    <TreePersonSearch
      query={searchQuery}
      onQueryChange={onSearchQueryChange}
      candidates={searchCandidates}
      onSelectCandidate={(person) => {
        onCloseMobileFilters();
        onSelectSearchPerson(person);
      }}
      mobileOpen={mobileSearchOpen}
      onMobileOpenChange={onMobileSearchOpenChange}
      onDesktopOpenChange={onDesktopSearchOpenChange}
    />

    {populatedBranches.length > 1 && (
      <select
        className={joinClasses(cx(controlStyles, 'pill-btn'), cx(treeToolbarStyles, 'tree-branch-select'))}
        aria-label={KINLOOM_VOCABULARY.tree.branchSelectAria}
        value={branchFilter}
        onChange={(e) => {
          onBranchFilterChange(e.target.value);
        }}
      >
        <option value="all">
          {KINLOOM_VOCABULARY.tree.allBranches} ({Reflect.get(branchCounts, 'all') || 0})
        </option>
        {populatedBranches.map((branch) => (
          <option key={branch.id} value={branch.id}>
            {branch.label} ({branchCounts[branch.id] || 0})
          </option>
        ))}
      </select>
    )}

    {showAnchorPicker && onSelectAnchor && onAnchorQueryChange && onResetAnchor && (
      <TreeAnchorPicker
        activeAnchor={activeAnchor}
        query={anchorQuery}
        onQueryChange={onAnchorQueryChange}
        candidates={anchorCandidates}
        onSelectAnchor={(person) => {
          onSelectAnchor(person);
          onCloseMobileFilters();
        }}
        onResetAnchor={onResetAnchor}
        maxGenerations={maxGenerations}
        onMaxGenerationsChange={onMaxGenerationsChange}
        onOpenChange={onAnchorPopoverOpenChange}
      />
    )}

    <SharePageButton
      pageTitle={sharePageTitle}
      isLiving={shareIsLiving}
      className={joinClasses(
        cx(controlStyles, 'pill-btn'),
        cx(treeToolbarStyles, 'tree-share-btn'),
        'print-hide'
      )}
    />

    {onOpenWallPrint && (
      <button
        type="button"
        className={joinClasses(cx(controlStyles, 'pill-btn'), cx(treeToolbarStyles, 'tree-wall-print-btn'))}
        onClick={() => {
          onCloseMobileFilters();
          onOpenWallPrint();
        }}
      >
        Wall Print
      </button>
    )}

    {canEdit && (
      <button
        type="button"
        className={cx(controlStyles, 'pill-btn tree-add-person-btn')}
        onClick={() => {
          onCloseMobileFilters();
          onAddPerson();
        }}
      >
        {KINLOOM_VOCABULARY.tree.addPerson}
      </button>
    )}
  </div>
);
