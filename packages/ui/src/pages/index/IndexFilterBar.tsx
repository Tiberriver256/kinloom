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

const INDEX_VIEW_MODES: readonly (readonly [PeopleDirectoryView, string])[] = [
  ['era', 'By Era'],
  ['az', 'A–Z'],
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
    backdropDataAttribute: 'data-filters-backdrop',
  });
  const familyPrefix = normalizeFamilyPrefix(familyName);

  return (
    <>
      <MobileFilterBackdrop styles={indexStyles} prefix="index-filters" drawer={drawer} />
      <div
        ref={drawer.shellRef}
        className={joinClasses(
          cx(controlStyles, 'filter-bar'),
          cx(indexStyles, `index-filter-bar${mobileFiltersOpen ? ' is-filters-open' : ''}`)
        )}
      >
        <div className={cx(indexStyles, 'index-filter-actions')}>
          <div className={cx(indexStyles, 'index-toolbar-primary')}>
            <div role="group" aria-label="Directory view" className={cx(indexStyles, 'index-view-segmented')}>
              {INDEX_VIEW_MODES.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={cx(indexStyles, `index-view-btn${view === id ? ' is-active' : ''}`)}
                  aria-pressed={view === id}
                  onClick={() => {
                    onViewChange(id);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            <MobileFilterTriggerButton
              styles={indexStyles}
              prefix="index-filters"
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
              `index-filters-panel${mobileFiltersOpen ? ' is-open' : ''}${showBranchSelector ? ' has-branch-select' : ''}`
            )}
            data-filters-open={String(mobileFiltersOpen)}
            data-photo-saturated={String(model.isPhotoFilterSaturated)}
          >
            <MobileFilterSheetHeader
              styles={indexStyles}
              prefix="index-filters"
              drawer={drawer}
              title="Filter archive"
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
              className={cx(
                indexStyles,
                `index-filter-toggles${showBranchSelector ? ' has-branch-select' : ''}`
              )}
            >
              {showBranchSelector && (
                <select
                  aria-label="Filter by family branch"
                  className={joinClasses(
                    cx(controlStyles, 'pill-btn'),
                    cx(indexStyles, 'index-branch-select')
                  )}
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
          </div>
        </div>
      </div>
    </>
  );
};
