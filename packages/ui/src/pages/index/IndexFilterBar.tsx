import type React from 'react';
import { useEffect, useId, useRef } from 'react';
import { Select } from '../../components/Select.js';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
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

function attachMobileScrollLock(): () => void {
  const html = document.documentElement;
  const body = document.body;
  let locked = false;
  let prevHtml = '';
  let prevBody = '';

  const setLocked = (next: boolean): void => {
    if (next === locked) return;
    if (next) {
      prevHtml = html.style.overflow;
      prevBody = body.style.overflow;
      html.style.overflow = body.style.overflow = 'hidden';
    } else {
      html.style.overflow = prevHtml;
      body.style.overflow = prevBody;
    }
    locked = next;
  };

  const sync = (): void => setLocked(window.innerWidth <= 768);
  sync();
  window.addEventListener('resize', sync, { passive: true });
  return (): void => {
    window.removeEventListener('resize', sync);
    setLocked(false);
  };
}

function attachFilterDismissListeners(
  filterShellRef: React.RefObject<HTMLDivElement | null>,
  filtersTriggerRef: React.RefObject<HTMLButtonElement | null>,
  onClose: () => void
): () => void {
  const onPointerDown = (e: MouseEvent): void => {
    if (e.target instanceof Element && e.target.closest('[data-filters-backdrop="true"]')) {
      return;
    }
    if (filterShellRef.current && e.target instanceof Node && !filterShellRef.current.contains(e.target)) {
      onClose();
    }
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      filtersTriggerRef.current?.focus();
    }
  };
  document.addEventListener('mousedown', onPointerDown);
  document.addEventListener('keydown', onKeyDown);
  return (): void => {
    document.removeEventListener('mousedown', onPointerDown);
    document.removeEventListener('keydown', onKeyDown);
  };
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
        className={cx(indexStyles, 'index-view-btn', view === 'era' && 'is-active')}
        aria-pressed={view === 'era'}
        onClick={() => {
          onViewChange('era');
        }}
      >
        By Era
      </button>
      <button
        type="button"
        className={cx(indexStyles, 'index-view-btn', view === 'az' && 'is-active')}
        aria-pressed={view === 'az'}
        onClick={() => {
          onViewChange('az');
        }}
      >
        A–Z
      </button>
    </div>

    <button
      ref={filtersTriggerRef}
      type="button"
      className={joinClasses(
        cx(controlStyles, 'pill-btn'),
        cx(
          indexStyles,
          'index-filters-toggle-btn',
          mobileFiltersOpen && 'active',
          activeFilterCount > 0 && 'has-active'
        )
      )}
      aria-expanded={mobileFiltersOpen}
      aria-controls={filtersPanelId}
      aria-label={activeFilterCount > 0 ? `Filters (${activeFilterCount} active)` : 'Filters'}
      onClick={onToggleFilters}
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
          className={cx(indexStyles, 'index-filters-badge')}
          data-active-count={activeFilterCount}
          aria-hidden="true"
        >
          {activeFilterCount}
        </span>
      )}
    </button>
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
  const filtersPanelId = useId();
  const filterShellRef = useRef<HTMLDivElement | null>(null);
  const filtersTriggerRef = useRef<HTMLButtonElement | null>(null);
  const filtersCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const filtersDialogRef = useDialogFocusTrap<HTMLDivElement>({
    open: mobileFiltersOpen,
    onClose: () => {
      onSetMobileFiltersOpen(false);
    },
    initialFocusRef: filtersCloseBtnRef,
  });

  useEffect(() => {
    if (!mobileFiltersOpen) {
      return undefined;
    }
    return attachFilterDismissListeners(filterShellRef, filtersTriggerRef, () => {
      onSetMobileFiltersOpen(false);
    });
  }, [mobileFiltersOpen, onSetMobileFiltersOpen]);

  useEffect(() => {
    if (!mobileFiltersOpen || typeof window === 'undefined') {
      return undefined;
    }
    return attachMobileScrollLock();
  }, [mobileFiltersOpen]);

  const familyPrefix = normalizeFamilyPrefix(familyName);
  const dialogProps = mobileFiltersOpen
    ? {
        role: 'dialog' as const,
        'aria-modal': 'true' as const,
        'aria-labelledby': `${filtersPanelId}-title`,
      }
    : {};

  return (
    <>
      {mobileFiltersOpen && (
        <div
          className={cx(indexStyles, 'index-filters-backdrop')}
          data-filters-backdrop="true"
          aria-hidden="true"
          onMouseDown={(e) => {
            e.preventDefault();
          }}
          onClick={() => {
            onSetMobileFiltersOpen(false);
          }}
        />
      )}
      <div
        ref={filterShellRef}
        className={joinClasses(
          cx(controlStyles, 'filter-bar'),
          cx(indexStyles, 'index-filter-bar', mobileFiltersOpen && 'is-filters-open')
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
              'index-filters-panel',
              mobileFiltersOpen && 'is-open',
              showBranchSelector && 'has-branch-select'
            )}
            data-filters-open={mobileFiltersOpen ? 'true' : 'false'}
            data-photo-saturated={model.isPhotoFilterSaturated ? 'true' : 'false'}
          >
            <div className={cx(indexStyles, 'index-filters-sheet-header')}>
              <span id={`${filtersPanelId}-title`} className={cx(indexStyles, 'index-filters-sheet-title')}>
                Filter archive
              </span>
              <button
                ref={filtersCloseBtnRef}
                type="button"
                className={cx(indexStyles, 'index-filters-sheet-close')}
                onClick={() => {
                  onSetMobileFiltersOpen(false);
                  filtersTriggerRef.current?.focus();
                }}
              >
                Done
              </button>
            </div>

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
                aria-label={
                  familyPrefix
                    ? `Filter ${familyPrefix} people by name or place`
                    : 'Filter people by name or place'
                }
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
