import type { RevisionId } from '@kinloom/core';
import { CHANGE_KIND_LABELS, CHANGE_KINDS } from '@kinloom/core/changesets';
import type React from 'react';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { EmptyStateNotice } from '../../components/Atoms.js';
import atomStyles from '../../components/Atoms.module.css';
import { Select } from '../../components/Select.js';
import { handleTablistKeyDown, scrollBehaviorForMotion } from '../../hooks/keyboardNav.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import changesStyles from '../RecentChangesPage.module.css';
import {
  type AuthorFilter,
  type ChangeKindFilter,
  getEmptyRevisionFeedMessage,
  parseChangeKindFilterParam,
} from './recentChangesViewModel.js';

const AUTHOR_TABS: readonly (readonly [AuthorFilter, string])[] = [
  ['all', 'All Authors'],
  ['human', 'Family Editors'],
  ['agent', 'Research Agents'],
  ['system_seed', 'Initial Seed'],
];

const AUTHOR_TAB_IDS = ['all', 'human', 'agent', 'system_seed'] as const;

export interface RecentChangesBannerProps {
  readonly totalRevisionsCount: number;
  readonly filteredCount: number;
  readonly visibleCount?: number | undefined;
  readonly totalCount: number | null;
  readonly nextCursor: RevisionId | null;
  readonly batchCount: number;
  readonly unreviewedGroupCount: number;
}

const RecentChangesCountLine: React.FC<{
  readonly effectiveVisibleCount: number;
  readonly filteredCount: number;
  readonly totalCount: number | null;
  readonly nextCursor: RevisionId | null;
}> = ({ effectiveVisibleCount, filteredCount, totalCount, nextCursor }) => {
  if (effectiveVisibleCount !== filteredCount) {
    return (
      <>
        Showing <strong>{effectiveVisibleCount.toLocaleString()}</strong> matching{' '}
        {effectiveVisibleCount === 1 ? 'change' : 'changes'} ({filteredCount.toLocaleString()} loaded)
      </>
    );
  }
  if (totalCount !== null && totalCount > filteredCount) {
    return (
      <>
        Showing <strong>{filteredCount.toLocaleString()}</strong> of{' '}
        <strong>{totalCount.toLocaleString()}</strong> changes
      </>
    );
  }
  if (nextCursor !== null) {
    return (
      <>
        Showing <strong>{filteredCount.toLocaleString()}</strong> of{' '}
        <strong>{filteredCount.toLocaleString()}+</strong> changes
      </>
    );
  }
  return (
    <>
      <strong>{filteredCount.toLocaleString()}</strong> {filteredCount === 1 ? 'change' : 'changes'} shown
    </>
  );
};

export const RecentChangesBanner: React.FC<RecentChangesBannerProps> = ({
  totalRevisionsCount,
  filteredCount,
  visibleCount,
  totalCount,
  nextCursor,
  batchCount,
  unreviewedGroupCount,
}) => {
  const effectiveVisibleCount = visibleCount ?? filteredCount;
  return (
    <section className={joinClasses(cx(layoutStyles, 'wire-banner'), cx(changesStyles, 'changes-banner'))}>
      <div>
        <h1>{KINLOOM_VOCABULARY.stewardship.fieldReportsHeading}</h1>
        <p>Plain-English record of family edits, research batches, and archive imports.</p>
      </div>
      {totalRevisionsCount > 0 && (
        <div
          className={joinClasses(cx(atomStyles, 'folio-metrics'), cx(changesStyles, 'changes-folio-metrics'))}
        >
          <div>
            <RecentChangesCountLine
              effectiveVisibleCount={effectiveVisibleCount}
              filteredCount={filteredCount}
              totalCount={totalCount}
              nextCursor={nextCursor}
            />
          </div>
          <div>
            <strong>{batchCount}</strong> {batchCount === 1 ? 'batch' : 'batches'} ·{' '}
            <strong>{unreviewedGroupCount}</strong> {nextCursor !== null ? 'loaded ' : ''}awaiting review
          </div>
        </div>
      )}
    </section>
  );
};

export interface RecentChangesToolbarProps {
  readonly tabBaseId: string;
  readonly tabpanelId: string;
  readonly authorFilter: AuthorFilter;
  readonly onlyUnreviewed: boolean;
  readonly unreviewedGroupCount: number;
  readonly changeKindFilter?: ChangeKindFilter | undefined;
  readonly hideMaintenance?: boolean | undefined;
  readonly onApplyFilters: (nextAuthor: AuthorFilter, nextUnreviewed: boolean) => void;
  readonly onChangeKindFilter?: ((nextKind: ChangeKindFilter) => void) | undefined;
  readonly onToggleHideMaintenance?: (() => void) | undefined;
}

export const RecentChangesToolbar: React.FC<RecentChangesToolbarProps> = ({
  tabBaseId,
  tabpanelId,
  authorFilter,
  onlyUnreviewed,
  unreviewedGroupCount,
  changeKindFilter = 'all',
  hideMaintenance = false,
  onApplyFilters,
  onChangeKindFilter,
  onToggleHideMaintenance,
}) => {
  const authorTabRefs = useRef<Partial<Record<AuthorFilter, HTMLButtonElement | null>>>({});

  useEffect(() => {
    const activeTabEl = authorTabRefs.current[authorFilter];
    if (activeTabEl && typeof activeTabEl.scrollIntoView === 'function') {
      activeTabEl.scrollIntoView({
        behavior: scrollBehaviorForMotion(),
        block: 'nearest',
        inline: 'nearest',
      });
    }
  }, [authorFilter]);

  return (
    <div className={cx(changesStyles, 'changes-toolbar')}>
      <div
        className={joinClasses(cx(controlStyles, 'filter-bar'), cx(changesStyles, 'changes-author-tabs'))}
        role="tablist"
        aria-label="Filter revision history by author type"
        onKeyDown={(event) => {
          handleTablistKeyDown(event, AUTHOR_TAB_IDS, authorFilter, (next) => {
            onApplyFilters(next, onlyUnreviewed);
          });
        }}
      >
        {AUTHOR_TABS.map(([id, label]) => (
          <button
            key={id}
            id={`${tabBaseId}-tab-${id}`}
            ref={(node) => {
              authorTabRefs.current[id] = node;
            }}
            type="button"
            role="tab"
            tabIndex={authorFilter === id ? 0 : -1}
            aria-selected={authorFilter === id}
            aria-controls={tabpanelId}
            className={cx(controlStyles, `pill-btn ${authorFilter === id ? 'active' : ''}`)}
            onClick={(e) => {
              onApplyFilters(id, onlyUnreviewed);
              if (typeof e.currentTarget.scrollIntoView === 'function') {
                e.currentTarget.scrollIntoView({
                  behavior: scrollBehaviorForMotion(),
                  inline: 'center',
                  block: 'nearest',
                });
              }
            }}
          >
            {label}
          </button>
        ))}
      </div>

      <div className={cx(changesStyles, 'changes-filter-controls')}>
        {onChangeKindFilter && (
          <Select
            variant="compact"
            aria-label="Filter by change category"
            value={changeKindFilter}
            className={cx(changesStyles, 'changes-kind-select')}
            onChange={(e) => {
              onChangeKindFilter(parseChangeKindFilterParam(e.target.value));
            }}
          >
            <option value="all">All categories</option>
            {CHANGE_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {CHANGE_KIND_LABELS[kind]}
              </option>
            ))}
          </Select>
        )}

        {onToggleHideMaintenance && (
          <button
            type="button"
            aria-pressed={hideMaintenance}
            className={joinClasses(
              cx(controlStyles, `pill-btn ${hideMaintenance ? 'active' : ''}`),
              cx(changesStyles, 'changes-maintenance-toggle')
            )}
            onClick={onToggleHideMaintenance}
          >
            Hide minor cleanup &amp; reverts
          </button>
        )}

        <button
          type="button"
          aria-pressed={onlyUnreviewed}
          className={joinClasses(
            cx(controlStyles, `pill-btn ${onlyUnreviewed ? 'active' : ''}`),
            cx(changesStyles, 'changes-review-toggle')
          )}
          onClick={() => {
            onApplyFilters(authorFilter, !onlyUnreviewed);
          }}
        >
          {KINLOOM_VOCABULARY.stewardship.needsReviewLabel} ({unreviewedGroupCount})
        </button>
      </div>
    </div>
  );
};

export interface RecentChangesEmptyStateProps {
  readonly authorFilter: AuthorFilter;
  readonly onlyUnreviewed: boolean;
  readonly changeKindFilter?: ChangeKindFilter | undefined;
  readonly hideMaintenance?: boolean | undefined;
  readonly loadedCount?: number | undefined;
  readonly hasMore?: boolean | undefined;
  readonly canEdit: boolean;
  readonly onApplyFilters: (nextAuthor: AuthorFilter, nextUnreviewed: boolean) => void;
  readonly onResetAllFilters?: (() => void) | undefined;
}

export const RecentChangesEmptyState: React.FC<RecentChangesEmptyStateProps> = ({
  authorFilter,
  onlyUnreviewed,
  changeKindFilter = 'all',
  hideMaintenance = false,
  loadedCount,
  hasMore,
  canEdit,
  onApplyFilters,
  onResetAllFilters,
}) => {
  const hasCategoryFilter = changeKindFilter !== 'all' || hideMaintenance;
  const isDefaultView = authorFilter === 'all' && !onlyUnreviewed && !hasCategoryFilter;
  const action =
    onlyUnreviewed || hasCategoryFilter ? (
      <button
        type="button"
        className={cx(controlStyles, 'pill-btn')}
        onClick={() => {
          if (onResetAllFilters) {
            onResetAllFilters();
          } else {
            onApplyFilters('all', false);
          }
        }}
      >
        Show all changes
      </button>
    ) : authorFilter !== 'all' ? (
      <button
        type="button"
        className={cx(controlStyles, 'pill-btn')}
        onClick={() => {
          onApplyFilters('all', onlyUnreviewed);
        }}
      >
        Show all authors
      </button>
    ) : (
      <Link to="/" className={cx(controlStyles, 'cta-btn-primary')}>
        {canEdit ? 'Browse People to Edit →' : 'Explore People Directory →'}
      </Link>
    );

  return (
    <EmptyStateNotice
      eyebrow={isDefaultView ? 'Revision Ledger' : 'Filtered Ledger'}
      title={
        isDefaultView
          ? 'No archival changes have been recorded yet.'
          : getEmptyRevisionFeedMessage(authorFilter, onlyUnreviewed, changeKindFilter, hideMaintenance, {
              loadedCount,
              hasMore,
            })
      }
      body={
        isDefaultView
          ? 'Family edits and research batches appear here once contributors update records.'
          : undefined
      }
      action={action}
      secondaryAction={
        isDefaultView ? (
          <Link to="/evidence" className={cx(controlStyles, 'cta-btn-secondary')}>
            Inspect Evidence &amp; Sources
          </Link>
        ) : undefined
      }
    />
  );
};

export interface RecentChangesPaginationProps {
  readonly filteredCount: number;
  readonly totalCount: number | null;
  readonly loadingMore: boolean;
  readonly onLoadMore: () => Promise<void>;
}

export const RecentChangesPagination: React.FC<RecentChangesPaginationProps> = ({
  filteredCount,
  totalCount,
  loadingMore,
  onLoadMore,
}) => (
  <div className={cx(changesStyles, 'changes-pagination')}>
    <span className={cx(changesStyles, 'changes-pagination-summary')}>
      {totalCount !== null
        ? `Showing ${filteredCount.toLocaleString()} of ${totalCount.toLocaleString()} total changes`
        : `Showing ${filteredCount.toLocaleString()} recent changes — older revisions available`}
    </span>
    <button
      type="button"
      className={cx(changesStyles, 'changes-load-more-btn')}
      disabled={loadingMore}
      onClick={() => {
        void onLoadMore();
      }}
    >
      {loadingMore ? 'Loading older changes…' : 'Load older changes'}
    </button>
  </div>
);
