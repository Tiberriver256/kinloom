import type React from 'react';
import { useRef } from 'react';
import {
  MobileFilterBackdrop,
  MobileFilterSheetHeader,
  MobileFilterTriggerButton,
} from '../../components/MobileFilterDrawerChrome.js';
import { useMobileFilterDrawer } from '../../hooks/useMobileFilterDrawer.js';
import { cx, joinClasses } from '../../lib/cx.js';
import type { PeopleDirectoryModel, PeopleDirectoryView } from '../../lib/peopleDirectoryModel.js';
import { normalizeFamilyPrefix } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import indexStyles from '../IndexPage.module.css';

export interface IndexFilterBarProps {
  readonly familyName: string;
  readonly view: PeopleDirectoryView;
  readonly branch: string;
  readonly query: string;
  readonly onlyWithPhotos: boolean;
  readonly hasActiveFilters: boolean;
  readonly showBranchSelector: boolean;
  readonly model: PeopleDirectoryModel;
  readonly mobileFiltersOpen: boolean;
  readonly onSetMobileFiltersOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly onViewChange: (nextView: PeopleDirectoryView) => void;
  readonly onBranchChange: (nextBranch: string) => void;
  readonly onQueryChange: (nextQuery: string) => void;
  readonly onQueryTrim: () => void;
  readonly onTogglePhotos: () => void;
  readonly onClearFilters: () => void;
}

interface ViewAndTriggerRowProps {
  readonly view: PeopleDirectoryView;
  readonly activeFilterCount: number;
  readonly mobileFiltersOpen: boolean;
  readonly filtersPanelId: string;
  readonly filtersTriggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly onViewChange: (nextView: PeopleDirectoryView) => void;
  readonly onToggleFilters: () => void;
}

const ViewAndTriggerRow: React.FC<ViewAndTriggerRowProps> = ({
  view,
  activeFilterCount,
  mobileFiltersOpen,
  filtersPanelId,
  filtersTriggerRef,
  onViewChange,
  onToggleFilters,
}) => (
  <div className={cx(indexStyles, 'index-toolbar-primary')}>
    <div role="group" aria-label="Directory view" className={cx(indexStyles, 'index-view-segmented')}>
      <button
        type="button"
        className={cx(indexStyles, view === 'era' ? 'index-view-btn is-active' : 'index-view-btn')}
        aria-pressed={view === 'era'}
        onClick={() => {
          onViewChange('era');
        }}
      >
        By Era
      </button>
      <button
        type="button"
        className={cx(indexStyles, view === 'az' ? 'index-view-btn is-active' : 'index-view-btn')}
        aria-pressed={view === 'az'}
        onClick={() => {
          onViewChange('az');
        }}
      >
        A–Z
      </button>
    </div>

    <MobileFilterTriggerButton
      styles={indexStyles}
      classPrefix="index-filters"
      triggerRef={filtersTriggerRef}
      open={mobileFiltersOpen}
      activeCount={activeFilterCount}
      controlsId={filtersPanelId}
      onToggle={onToggleFilters}
    />
  </div>
);

interface FilterTogglesProps {
  readonly showBranchSelector: boolean;
  readonly branch: string;
  readonly onlyWithPhotos: boolean;
  readonly hasActiveFilters: boolean;
  readonly model: PeopleDirectoryModel;
  readonly onBranchChange: (nextBranch: string) => void;
  readonly onTogglePhotos: () => void;
  readonly onClearFilters: () => void;
}

const FilterToggles: React.FC<FilterTogglesProps> = ({
  showBranchSelector,
  branch,
  onlyWithPhotos,
  hasActiveFilters,
  model,
  onBranchChange,
  onTogglePhotos,
  onClearFilters,
}) => (
  <div className={cx(indexStyles, `index-filter-toggles${showBranchSelector ? ' has-branch-select' : ''}`)}>
    {showBranchSelector && (
      <select
        aria-label="Filter by family branch"
        className={joinClasses(cx(controlStyles, 'pill-btn'), cx(indexStyles, 'index-branch-select'))}
        value={branch}
        onChange={(e) => {
          onBranchChange(e.target.value);
        }}
      >
        {/* biome-ignore lint/complexity/useLiteralKeys: TS4111 noPropertyAccessFromIndexSignature */}
        <option value="all">All Branches ({model.branchCounts['all']})</option>
        {model.populatedBranches.map((branchOption) => (
          <option key={branchOption.id} value={branchOption.id}>
            {branchOption.label} ({model.branchCounts[branchOption.id] || 0})
          </option>
        ))}
      </select>
    )}

    <div className={cx(indexStyles, 'index-filter-secondary-row')}>
      <button
        type="button"
        className={joinClasses(
          cx(controlStyles, `pill-btn index-media-filter-btn ${onlyWithPhotos ? 'active' : ''}`),
          cx(indexStyles, 'index-media-filter-btn')
        )}
        aria-pressed={onlyWithPhotos}
        onClick={onTogglePhotos}
      >
        With photos ({model.withPhotosCount})
      </button>

      {hasActiveFilters && (
        <button
          type="button"
          className={joinClasses(
            cx(controlStyles, 'pill-btn index-clear-btn'),
            cx(indexStyles, 'index-clear-btn')
          )}
          onClick={onClearFilters}
        >
          Clear
        </button>
      )}
    </div>
  </div>
);

export const IndexFilterBar: React.FC<IndexFilterBarProps> = ({
  familyName,
  view,
  branch,
  query,
  onlyWithPhotos,
  hasActiveFilters,
  showBranchSelector,
  model,
  mobileFiltersOpen,
  onSetMobileFiltersOpen,
  onViewChange,
  onBranchChange,
  onQueryChange,
  onQueryTrim,
  onTogglePhotos,
  onClearFilters,
}) => {
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const {
    panelId: filtersPanelId,
    titleId: filtersTitleId,
    shellRef: filterShellRef,
    triggerRef: filtersTriggerRef,
    closeButtonRef: filtersCloseBtnRef,
    dialogRef: filtersDialogRef,
    dialogProps,
    closeAndRestoreFocus,
  } = useMobileFilterDrawer({
    open: mobileFiltersOpen,
    onClose: () => {
      onSetMobileFiltersOpen(false);
    },
    backdropDataAttribute: 'data-filters-backdrop',
  });

  return (
    <>
      <MobileFilterBackdrop
        open={mobileFiltersOpen}
        styles={indexStyles}
        classPrefix="index-filters"
        dataAttribute="data-filters-backdrop"
        onClose={() => {
          onSetMobileFiltersOpen(false);
        }}
      />
      <div
        ref={filterShellRef}
        className={joinClasses(
          cx(controlStyles, 'filter-bar'),
          cx(indexStyles, `index-filter-bar${mobileFiltersOpen ? ' is-filters-open' : ''}`)
        )}
      >
        <div className={cx(indexStyles, 'index-filter-actions')}>
          <ViewAndTriggerRow
            view={view}
            activeFilterCount={model.activeFilterCount}
            mobileFiltersOpen={mobileFiltersOpen}
            filtersPanelId={filtersPanelId}
            filtersTriggerRef={filtersTriggerRef}
            onViewChange={onViewChange}
            onToggleFilters={() => {
              onSetMobileFiltersOpen((open) => !open);
            }}
          />

          <div
            ref={filtersDialogRef}
            id={filtersPanelId}
            {...dialogProps}
            className={cx(
              indexStyles,
              `index-filters-panel${mobileFiltersOpen ? ' is-open' : ''}${showBranchSelector ? ' has-branch-select' : ''}`
            )}
            data-filters-open={mobileFiltersOpen ? 'true' : 'false'}
            data-photo-saturated={model.isPhotoFilterSaturated ? 'true' : 'false'}
          >
            <MobileFilterSheetHeader
              styles={indexStyles}
              classPrefix="index-filters"
              titleId={filtersTitleId}
              title="Filter archive"
              closeButtonRef={filtersCloseBtnRef}
              onClose={closeAndRestoreFocus}
            />

            <div className={cx(indexStyles, 'index-search-field')}>
              <input
                ref={searchInputRef}
                type="search"
                spellCheck={false}
                autoComplete="off"
                autoCorrect="off"
                enterKeyHint="search"
                className={joinClasses(
                  cx(controlStyles, 'search-input'),
                  cx(indexStyles, query.length > 0 ? 'index-search-input has-clear' : 'index-search-input')
                )}
                placeholder="Filter people by name or place…"
                value={query}
                onChange={(e) => {
                  onQueryChange(e.target.value);
                }}
                onBlur={onQueryTrim}
                aria-label={(() => {
                  const familyPrefix = normalizeFamilyPrefix(familyName);
                  return familyPrefix
                    ? `Filter ${familyPrefix} people by name or place`
                    : 'Filter people by name or place';
                })()}
              />
              {query.length > 0 && (
                <button
                  type="button"
                  className={cx(indexStyles, 'index-search-clear-btn')}
                  aria-label="Clear search query"
                  onClick={() => {
                    onQueryChange('');
                    searchInputRef.current?.focus();
                  }}
                >
                  ×
                </button>
              )}
            </div>

            <FilterToggles
              showBranchSelector={showBranchSelector}
              branch={branch}
              onlyWithPhotos={onlyWithPhotos}
              hasActiveFilters={hasActiveFilters}
              model={model}
              onBranchChange={onBranchChange}
              onTogglePhotos={onTogglePhotos}
              onClearFilters={onClearFilters}
            />
          </div>
        </div>
      </div>
    </>
  );
};
