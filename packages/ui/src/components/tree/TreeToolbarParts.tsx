import type { BranchConfig, Person } from '@kinloom/core';
import type React from 'react';
import type { TreeSearchCandidate, TreeViewSurface } from '../../lib/archivalTreeModel.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { FAN_MAX_PROPORTIONAL_GENERATIONS, FAN_MIN_GENERATIONS } from '../../lib/tree/fanFocalPerson.js';
import type { FanLayoutMode, TreeColorMode } from '../../lib/tree/types.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import { Select } from '../Select.js';
import { SharePageButton } from '../SharePageButton.js';
import { TreeAnchorPicker } from './TreeAnchorPicker.js';
import { TreePersonSearch } from './TreePersonSearch.js';
import treeToolbarStyles from './TreeToolbar.module.css';

const FAN_RING_OPTIONS = Array.from(
  { length: FAN_MAX_PROPORTIONAL_GENERATIONS - FAN_MIN_GENERATIONS + 1 },
  (_, index) => FAN_MIN_GENERATIONS + index
);

function parseFanLayoutMode(value: string): FanLayoutMode {
  return value === 'proportional' ? 'proportional' : 'ahnentafel';
}

function parseTreeColorMode(value: string): TreeColorMode {
  if (value === 'completeness' || value === 'origin' || value === 'media') {
    return value;
  }
  return 'branch';
}

export function countActiveToolbarFilters(params: {
  readonly branchFilter: string;
  readonly showAnchorPicker: boolean;
  readonly activeAnchor: Person | null;
  readonly searchQuery: string;
  readonly colorMode?: TreeColorMode | undefined;
  readonly showResearchClues?: boolean | undefined;
  readonly fanLayoutMode?: FanLayoutMode | undefined;
  readonly isFanSurface?: boolean | undefined;
}): number {
  return (
    (params.branchFilter !== 'all' ? 1 : 0) +
    (params.showAnchorPicker && params.activeAnchor !== null ? 1 : 0) +
    (params.searchQuery.trim().length > 0 ? 1 : 0) +
    (params.colorMode && params.colorMode !== 'branch' ? 1 : 0) +
    (params.showResearchClues ? 1 : 0) +
    (params.isFanSurface && params.fanLayoutMode === 'proportional' ? 1 : 0)
  );
}

export interface TreeToolbarPrimaryBarProps {
  readonly surface: TreeViewSurface;
  readonly onSelectSurface: (nextSurface: TreeViewSurface) => void;
  readonly filtersTriggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly mobileFiltersOpen: boolean;
  readonly activeFilterCount: number;
  readonly filtersPanelId: string;
  readonly onToggleMobileFilters: () => void;
}

export const TreeToolbarPrimaryBar: React.FC<TreeToolbarPrimaryBarProps> = ({
  surface,
  onSelectSurface,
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
        className={cx(controlStyles, `pill-btn tree-seg-btn${surface === 'diagram' ? ' active' : ''}`)}
        aria-pressed={surface === 'diagram'}
        onClick={() => {
          onSelectSurface('diagram');
        }}
      >
        {KINLOOM_VOCABULARY.tree.treeViewShort}
      </button>
      <button
        type="button"
        className={cx(controlStyles, `pill-btn tree-seg-btn${surface === 'fan' ? ' active' : ''}`)}
        aria-pressed={surface === 'fan'}
        onClick={() => {
          onSelectSurface('fan');
        }}
      >
        {KINLOOM_VOCABULARY.tree.fanViewShort}
      </button>
    </div>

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
      aria-label={activeFilterCount > 0 ? `Options (${activeFilterCount} active)` : 'Options'}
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
      <span>Options</span>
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
  readonly isFanSurface: boolean;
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
  readonly showFocalPicker: boolean;
  readonly activeAnchor: Person | null;
  readonly anchorQuery: string;
  readonly onAnchorQueryChange?: ((nextQuery: string) => void) | undefined;
  readonly anchorCandidates: readonly TreeSearchCandidate[];
  readonly onSelectAnchor?: ((person: Person) => void) | undefined;
  readonly onResetAnchor?: (() => void) | undefined;
  readonly onAnchorPopoverOpenChange: (open: boolean) => void;
  readonly colorMode?: TreeColorMode | undefined;
  readonly onColorModeChange?: ((nextMode: TreeColorMode) => void) | undefined;
  readonly showResearchClues?: boolean | undefined;
  readonly onShowResearchCluesChange?: ((next: boolean) => void) | undefined;
  readonly fanLayoutMode?: FanLayoutMode | undefined;
  readonly onFanLayoutModeChange?: ((nextMode: FanLayoutMode) => void) | undefined;
  readonly fanMaxGenerations?: number | undefined;
  readonly onFanMaxGenerationsChange?: ((nextDepth: number) => void) | undefined;
  readonly onOpenWallPrint?: (() => void) | undefined;
  readonly sharePageTitle?: string | undefined;
  readonly shareIsLiving?: boolean | undefined;
  readonly canEdit: boolean;
  readonly onAddPerson: () => void;
}

function TreeToolbarOverlayControls({
  isFanSurface,
  fanLayoutMode,
  onFanLayoutModeChange,
  fanMaxGenerations,
  onFanMaxGenerationsChange,
  colorMode,
  onColorModeChange,
  showResearchClues,
  onShowResearchCluesChange,
}: {
  readonly isFanSurface: boolean;
  readonly fanLayoutMode: FanLayoutMode;
  readonly onFanLayoutModeChange?: ((nextMode: FanLayoutMode) => void) | undefined;
  readonly fanMaxGenerations?: number | undefined;
  readonly onFanMaxGenerationsChange?: ((nextDepth: number) => void) | undefined;
  readonly colorMode: TreeColorMode;
  readonly onColorModeChange?: ((nextMode: TreeColorMode) => void) | undefined;
  readonly showResearchClues: boolean;
  readonly onShowResearchCluesChange?: ((next: boolean) => void) | undefined;
}) {
  return (
    <>
      {isFanSurface && onFanLayoutModeChange && (
        <Select
          variant="compact"
          className={cx(treeToolbarStyles, 'tree-overlay-select tree-fan-layout-select')}
          aria-label="Fan chart layout"
          value={fanLayoutMode}
          onChange={(e) => {
            onFanLayoutModeChange(parseFanLayoutMode(e.target.value));
          }}
        >
          <option value="ahnentafel">Fan: Equal slots</option>
          <option value="proportional">Fan: Proportional</option>
        </Select>
      )}

      {isFanSurface && onFanMaxGenerationsChange && fanMaxGenerations !== undefined && (
        <Select
          variant="compact"
          className={cx(treeToolbarStyles, 'tree-overlay-select tree-fan-depth-select')}
          aria-label="Fan ring depth"
          value={String(fanMaxGenerations)}
          onChange={(e) => {
            const parsed = Number.parseInt(e.target.value, 10);
            if (Number.isFinite(parsed)) {
              onFanMaxGenerationsChange(parsed);
            }
          }}
        >
          {FAN_RING_OPTIONS.map((depth) => (
            <option key={depth} value={String(depth)}>
              {depth} rings
            </option>
          ))}
        </Select>
      )}

      {onColorModeChange && (
        <Select
          variant="compact"
          className={cx(treeToolbarStyles, 'tree-overlay-select tree-color-mode-select')}
          aria-label="Color by"
          value={colorMode}
          onChange={(e) => {
            onColorModeChange(parseTreeColorMode(e.target.value));
          }}
        >
          <option value="branch">Color: Branch</option>
          <option value="completeness">Color: Completeness</option>
          <option value="origin">Color: Birth origin</option>
          <option value="media">Color: Media</option>
        </Select>
      )}

      {onShowResearchCluesChange && (
        <button
          type="button"
          className={joinClasses(
            cx(controlStyles, 'pill-btn'),
            cx(treeToolbarStyles, `tree-research-clues-btn${showResearchClues ? ' active' : ''}`)
          )}
          aria-pressed={showResearchClues}
          onClick={() => {
            onShowResearchCluesChange(!showResearchClues);
          }}
        >
          Research clues
        </button>
      )}
    </>
  );
}

export const TreeToolbarFiltersPanel: React.FC<TreeToolbarFiltersPanelProps> = ({
  filtersPanelId,
  mobileFiltersOpen,
  isFanSurface,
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
  showFocalPicker,
  activeAnchor,
  anchorQuery,
  onAnchorQueryChange,
  anchorCandidates,
  onSelectAnchor,
  onResetAnchor,
  onAnchorPopoverOpenChange,
  colorMode = 'branch',
  onColorModeChange,
  showResearchClues = false,
  onShowResearchCluesChange,
  fanLayoutMode = 'ahnentafel',
  onFanLayoutModeChange,
  fanMaxGenerations,
  onFanMaxGenerationsChange,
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
        {isFanSurface ? 'Fan Chart Options' : 'Tree Options'}
      </span>
      <button
        type="button"
        className={cx(treeToolbarStyles, 'tree-filters-sheet-close')}
        onClick={onCloseMobileFiltersToTrigger}
      >
        Done
      </button>
    </div>

    {!isFanSurface && (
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
    )}

    {!isFanSurface && populatedBranches.length > 1 && (
      <Select
        variant="compact"
        className={cx(treeToolbarStyles, 'tree-branch-select')}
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
      </Select>
    )}

    {showFocalPicker && onSelectAnchor && onAnchorQueryChange && onResetAnchor && (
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
        onOpenChange={onAnchorPopoverOpenChange}
      />
    )}

    <TreeToolbarOverlayControls
      isFanSurface={isFanSurface}
      fanLayoutMode={fanLayoutMode}
      onFanLayoutModeChange={onFanLayoutModeChange}
      fanMaxGenerations={fanMaxGenerations}
      onFanMaxGenerationsChange={onFanMaxGenerationsChange}
      colorMode={colorMode}
      onColorModeChange={onColorModeChange}
      showResearchClues={showResearchClues}
      onShowResearchCluesChange={onShowResearchCluesChange}
    />

    <SharePageButton
      shareKind={isFanSurface ? 'fan' : 'tree'}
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
