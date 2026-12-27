import type React from 'react';
import { useRef } from 'react';
import {
  MobileFilterBackdrop,
  MobileFilterSheetHeader,
  MobileFilterTriggerButton,
} from '../../components/MobileFilterDrawerChrome.js';
import { Select } from '../../components/Select.js';
import { useMobileFilterDrawer } from '../../hooks/useMobileFilterDrawer.js';
import { cx, joinClasses } from '../../lib/cx.js';
import type { PeopleDirectoryModel, PeopleDirectoryView } from '../../lib/peopleDirectoryModel.js';
import { normalizeFamilyPrefix } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import indexStyles from '../IndexPage.module.css';

const INDEX_VIEW_MODES: readonly (readonly [PeopleDirectoryView, string])[] = [
  ['generation', 'By Generation'],
  ['az', 'A-Z'],
];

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
  readonly showToggleAll: boolean;
  readonly allExpanded: boolean;
  readonly onToggleAll: () => void;
  readonly onSetMobileFiltersOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly onViewChange: (nextView: PeopleDirectoryView) => void;
  readonly onBranchChange: (nextBranch: string) => void;
  readonly onQueryChange: (nextQuery: string) => void;
  readonly onQueryTrim: () => void;
  readonly onTogglePhotos: () => void;
  readonly onClearFilters: () => void;
}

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
  showToggleAll,
  allExpanded,
  onToggleAll,
  onSetMobileFiltersOpen,
  onViewChange,
  onBranchChange,
  onQueryChange,
  onQueryTrim,
  onTogglePhotos,
  onClearFilters,
}) => {
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const drawer = useMobileFilterDrawer({
    open: mobileFiltersOpen,
    onClose: () => {
      onSetMobileFiltersOpen(false);
    },
    backdropAttr: 'data-filters-backdrop',
    styles: indexStyles,
    prefix: 'index-filters',
  });
  const familyPrefix = normalizeFamilyPrefix(familyName);

  return (
    <>
      <MobileFilterBackdrop drawer={drawer} />
      <div
        ref={drawer.shellRef}
        className={joinClasses(
          cx(controlStyles, 'filter-bar'),
          cx(indexStyles, 'index-filter-bar', mobileFiltersOpen && 'is-filters-open')
        )}
      >
        <div className={cx(indexStyles, 'index-filter-actions')}>
          <div className={cx(indexStyles, 'index-toolbar-primary')}>
            <div role="group" aria-label="Directory view" className={cx(indexStyles, 'index-view-segmented')}>
              {INDEX_VIEW_MODES.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={cx(indexStyles, 'index-view-btn', view === id && 'is-active')}
                  aria-pressed={view === id}
                  onClick={() => {
                    onViewChange(id);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            {showToggleAll && (
              <button
                type="button"
                className={cx(indexStyles, 'index-directory-toggle-all')}
                aria-expanded={allExpanded}
                onClick={onToggleAll}
              >
                {allExpanded ? 'Collapse all' : 'Expand all'}
              </button>
            )}

            <MobileFilterTriggerButton
              drawer={drawer}
              activeCount={model.activeFilterCount}
              onToggle={() => {
                onSetMobileFiltersOpen((open) => !open);
              }}
            />
          </div>

          <div
            ref={drawer.dialogRef}
            id={drawer.panelId}
            {...drawer.dialogProps}
            className={cx(
              indexStyles,
              'index-filters-panel',
              mobileFiltersOpen && 'is-open',
              showBranchSelector && 'has-branch-select'
            )}
            data-filters-open={String(mobileFiltersOpen)}
            data-photo-saturated={String(model.isPhotoFilterSaturated)}
          >
            <MobileFilterSheetHeader drawer={drawer} title="Filter archive" />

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
                  cx(indexStyles, 'index-search-input', query.length > 0 && 'has-clear')
                )}
                placeholder="Filter people by name or place…"
                value={query}
                onChange={(e) => {
                  onQueryChange(e.target.value);
                }}
                onBlur={onQueryTrim}
                aria-label={`Filter ${familyPrefix ? `${familyPrefix} ` : ''}people by name or place`}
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

            <div
              className={cx(indexStyles, 'index-filter-toggles', showBranchSelector && 'has-branch-select')}
            >
              {showBranchSelector && (
                <Select
                  variant="compact"
                  aria-label="Filter by family branch"
                  className={cx(indexStyles, 'index-branch-select')}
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
                </Select>
              )}

              <div className={cx(indexStyles, 'index-filter-secondary-row')}>
                <button
                  type="button"
                  className={joinClasses(
                    cx(controlStyles, 'pill-btn', onlyWithPhotos && 'active'),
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
                    className={joinClasses(cx(controlStyles, 'pill-btn'), cx(indexStyles, 'index-clear-btn'))}
                    onClick={onClearFilters}
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};
