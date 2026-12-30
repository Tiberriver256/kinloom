import type { Person, RevisionBatchMeta, RevisionRecord, SourceRecord } from '@kinloom/core';
import type React from 'react';
import { useId } from 'react';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { KinloomFooter } from '../components/KinloomFooter.js';
import wikiPanelStyles from '../components/wiki/WikiPanels.module.css';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { cx, joinClasses } from '../lib/cx.js';
import controlStyles from '../styles/Controls.module.css';
import layoutStyles from '../styles/Layout.module.css';
import changesStyles from './RecentChangesPage.module.css';
import {
  RecentChangesBanner,
  RecentChangesEmptyState,
  RecentChangesPagination,
  RecentChangesToolbar,
} from './recentChanges/RecentChangesHeader.js';
import { RevisionBatchGroupCard } from './recentChanges/RevisionBatchGroupCard.js';
import { RevisionFeedItem } from './recentChanges/RevisionFeedItem.js';
import { useRecentChangesFeed } from './recentChanges/useRecentChangesFeed.js';

export interface RecentChangesPageProps {
  initialRevisions?: readonly RevisionRecord[];
  initialBatches?: Readonly<Record<string, RevisionBatchMeta>>;
}

interface FeedPermissions {
  readonly canEdit: boolean;
  readonly canRevertRevision: boolean;
  readonly canRevertBatch: boolean;
  readonly canReviewRevision: boolean;
  readonly canReviewBatch: boolean;
  readonly canClearBatchReview: boolean;
}

const RecentChangesFeedBody: React.FC<{
  readonly feed: ReturnType<typeof useRecentChangesFeed>;
  readonly permissions: FeedPermissions;
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly sourcesById: ReadonlyMap<string, SourceRecord>;
}> = ({ feed, permissions, peopleById, sourcesById }) => {
  const handleToggleRevisionExpand = (id: number): void => {
    feed.setExpandedId(feed.expandedId === id ? null : id);
  };
  const handleRequestRevertRevision = (target: RevisionRecord): void => {
    feed.setPendingConfirm({ kind: 'revision', rev: target });
  };
  const handleCancelRevert = (): void => {
    feed.setPendingConfirm(null);
  };

  return (
    <>
      {feed.statusMessage && (
        <output className={cx(wikiPanelStyles, 'wiki-status-banner is-success')} aria-live="polite">
          {feed.statusMessage}
        </output>
      )}
      {feed.error && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
          {feed.error}
        </div>
      )}
      {feed.loading && <p className={cx(controlStyles, 'empty-ring-note')}>Loading revision history…</p>}
      {!feed.loading && !feed.error && feed.groupedFeed.length === 0 && (
        <RecentChangesEmptyState
          authorFilter={feed.authorFilter}
          onlyUnreviewed={feed.onlyUnreviewed}
          changeKindFilter={feed.changeKindFilter}
          hideMaintenance={feed.hideMaintenance}
          loadedCount={feed.filteredRevisions.length}
          hasMore={feed.nextCursor !== null}
          canEdit={permissions.canEdit}
          onApplyFilters={feed.applyFilters}
          onResetAllFilters={feed.resetAllFilters}
        />
      )}

      <div className={cx(wikiPanelStyles, 'wiki-changes-feed')}>
        {feed.groupedFeed.map((group) => {
          const groupWarnings = feed.duplicateWarningsByGroup.get(group.key) ?? [];
          if (group.batchId) {
            const batchExpanded = feed.batchExpansionOverrides[group.batchId] ?? group.revisions.length <= 5;
            return (
              <RevisionBatchGroupCard
                key={group.key}
                group={group}
                groupBatchId={group.batchId}
                groupWarnings={groupWarnings}
                batchExpanded={batchExpanded}
                expandedId={feed.expandedId}
                canRevertBatch={permissions.canRevertBatch}
                canRevertRevision={permissions.canRevertRevision}
                canReviewRevision={permissions.canReviewRevision}
                canReviewBatch={permissions.canReviewBatch}
                canClearBatchReview={permissions.canClearBatchReview}
                busyKey={feed.busyKey}
                pendingConfirm={feed.pendingConfirm}
                entityLinkByKey={feed.entityLinkByKey}
                peopleById={peopleById}
                sourcesById={sourcesById}
                onToggleBatchExpanded={feed.toggleBatchExpanded}
                onToggleRevisionExpand={handleToggleRevisionExpand}
                onRequestRevertBatch={(batchId, chunkBatchIds, count) => {
                  feed.setPendingConfirm({ kind: 'batch', batchId, chunkBatchIds, count });
                }}
                onRequestRevertRevision={handleRequestRevertRevision}
                onCancelRevert={handleCancelRevert}
                onConfirmRevertBatch={feed.handleRevertBatch}
                onConfirmRevertRevision={feed.handleRevertRevision}
                onMarkBatchReviewed={feed.handleMarkBatchReviewed}
                onClearBatchReview={feed.handleClearBatchReview}
                onMarkRevisionReviewed={feed.handleMarkRevisionReviewed}
                onClearRevisionReview={feed.handleClearRevisionReview}
              />
            );
          }

          const [rev] = group.revisions;
          if (!rev) {
            return null;
          }
          return (
            <RevisionFeedItem
              key={group.key}
              rev={rev}
              standalone
              isExpanded={feed.expandedId === rev.revision_id}
              canRevert={permissions.canRevertRevision}
              canReview={permissions.canReviewRevision}
              busyKey={feed.busyKey}
              pendingConfirm={feed.pendingConfirm}
              entityLinkByKey={feed.entityLinkByKey}
              peopleById={peopleById}
              sourcesById={sourcesById}
              duplicateWarnings={groupWarnings}
              onToggleExpand={handleToggleRevisionExpand}
              onRequestRevert={handleRequestRevertRevision}
              onCancelRevert={handleCancelRevert}
              onConfirmRevert={feed.handleRevertRevision}
              onMarkReviewed={feed.handleMarkRevisionReviewed}
              onClearReview={feed.handleClearRevisionReview}
            />
          );
        })}
      </div>

      {!feed.loading && feed.nextCursor !== null && (
        <RecentChangesPagination
          filteredCount={feed.filteredRevisions.length}
          totalCount={feed.totalCount}
          loadingMore={feed.loadingMore}
          onLoadMore={feed.handleLoadMore}
        />
      )}
    </>
  );
};

export const RecentChangesPage: React.FC<RecentChangesPageProps> = ({ initialRevisions, initialBatches }) => {
  const { bundle, peopleById, sourcesById, dataSource, capabilities, reloadArchive } = useArchiveData();
  const tabBaseId = useId();
  const feed = useRecentChangesFeed({
    initialRevisions,
    initialBatches,
    bundle,
    dataSource,
    reloadArchive,
  });

  const tabpanelId = `${tabBaseId}-panel`;
  const activeTabId = `${tabBaseId}-tab-${feed.authorFilter}`;
  const canReviewBatch = Boolean(capabilities.canEdit && dataSource.markBatchReviewed);
  const permissions: FeedPermissions = {
    canEdit: capabilities.canEdit,
    canRevertRevision: Boolean(capabilities.canEdit && dataSource.revertRevision),
    canRevertBatch: Boolean(capabilities.canEdit && dataSource.revertBatch),
    canReviewRevision: Boolean(capabilities.canEdit && dataSource.markRevisionReviewed),
    canReviewBatch,
    canClearBatchReview: Boolean(canReviewBatch && dataSource.clearBatchReview),
  };
  const showFilterToolbar =
    !feed.loading &&
    (feed.revisions.length > 0 ||
      feed.authorFilter !== 'all' ||
      feed.onlyUnreviewed ||
      feed.changeKindFilter !== 'all' ||
      feed.hideMaintenance);
  const batchCount = feed.allGroupedFeed.filter((g) => g.batchId !== null).length;
  const visibleRevisionCount = feed.groupedFeed.reduce((sum, g) => sum + g.revisions.length, 0);

  const feedBody = (
    <RecentChangesFeedBody
      feed={feed}
      permissions={permissions}
      peopleById={peopleById}
      sourcesById={sourcesById}
    />
  );

  return (
    <div className={cx(layoutStyles, 'page-shell')}>
      <ExplorerTopBar />
      <main
        id="main-content"
        className={joinClasses(cx(layoutStyles, 'place-page'), cx(changesStyles, 'changes-page'))}
      >
        <RecentChangesBanner
          totalRevisionsCount={feed.revisions.length}
          filteredCount={feed.filteredRevisions.length}
          visibleCount={visibleRevisionCount}
          totalCount={feed.totalCount}
          nextCursor={feed.nextCursor}
          batchCount={batchCount}
          unreviewedGroupCount={feed.unreviewedGroupCount}
        />

        {showFilterToolbar && (
          <RecentChangesToolbar
            tabBaseId={tabBaseId}
            tabpanelId={tabpanelId}
            authorFilter={feed.authorFilter}
            onlyUnreviewed={feed.onlyUnreviewed}
            unreviewedGroupCount={feed.unreviewedGroupCount}
            changeKindFilter={feed.changeKindFilter}
            hideMaintenance={feed.hideMaintenance}
            onApplyFilters={feed.applyFilters}
            onChangeKindFilter={feed.applyChangeKindFilter}
            onToggleHideMaintenance={feed.toggleHideMaintenance}
          />
        )}

        {showFilterToolbar ? (
          <div id={tabpanelId} role="tabpanel" aria-labelledby={activeTabId}>
            {feedBody}
          </div>
        ) : (
          <div id={tabpanelId}>{feedBody}</div>
        )}
      </main>
      <KinloomFooter />
    </div>
  );
};
