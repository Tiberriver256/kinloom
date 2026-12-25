import type { Person, RevisionRecord, SourceRecord } from '@kinloom/core';
import type { ChangeKind } from '@kinloom/core/changesets';
import type React from 'react';
import { useRef } from 'react';
import { Link } from 'react-router-dom';
import { InlineConfirmAction } from '../../components/wiki/InlineConfirmAction.js';
import { AuthorPill, StewardReviewBadge } from '../../components/wiki/WikiBadges.js';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { cx } from '../../lib/cx.js';
import {
  formatArchivalTimestamp,
  formatExactTimestampTitle,
  middleTruncateId,
} from '../../lib/formatTimestamp.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import changesStyles from '../RecentChangesPage.module.css';
import { ChangeKindBadge } from './ChangeKindBadge.js';
import { type DuplicateEventWarning, formatBatchReportSummary } from './fieldReportFormatter.js';
import { DuplicateEventWarningList, RevisionFeedItem } from './RevisionFeedItem.js';
import type { FeedGroup, PendingRevertConfirm, ResolvedEntityLink } from './recentChangesViewModel.js';

type BatchReportSummary = ReturnType<typeof formatBatchReportSummary>;

const BatchHeaderMain: React.FC<{
  readonly first: RevisionRecord;
  readonly groupBatchId: string;
  readonly headline: string;
  readonly changeKind: ChangeKind | null;
  readonly loadedCount: number;
  readonly totalRevisionCount: number;
  readonly revertedAt: string | null;
  readonly report: BatchReportSummary;
  readonly canClearBatchReview: boolean;
  readonly busyKey: string | null;
  readonly onClearBatchReview: (batchId: string) => Promise<void>;
}> = ({
  first,
  groupBatchId,
  headline,
  changeKind,
  loadedCount,
  totalRevisionCount,
  revertedAt,
  report,
  canClearBatchReview,
  busyKey,
  onClearBatchReview,
}) => {
  const extraTouchedCount = Math.max(0, report.totalTouchedCount - report.touchedRecords.length);
  return (
    <div className={cx(wikiPanelStyles, 'wiki-batch-main')}>
      <h2 className={cx(wikiPanelStyles, 'wiki-batch-headline')}>{headline}</h2>
      <div className={cx(wikiPanelStyles, 'wiki-revision-topline')}>
        {changeKind !== null && <ChangeKindBadge kind={changeKind} />}
        <AuthorPill authorType={first.author_type} authorName={first.author_name} />
        <span className={cx(wikiPanelStyles, 'wiki-panel-meta')}>
          <time dateTime={first.created_at} title={formatExactTimestampTitle(first.created_at)}>
            {formatArchivalTimestamp(first.created_at)}
          </time>
        </span>
        {totalRevisionCount > loadedCount && (
          <span className={cx(wikiPanelStyles, 'wiki-panel-meta')}>
            Showing {loadedCount.toLocaleString()} of {totalRevisionCount.toLocaleString()} changes
          </span>
        )}
        {revertedAt !== null && (
          <span
            className={cx(changesStyles, 'batch-reverted-badge')}
            title={`Reverted ${formatExactTimestampTitle(revertedAt)}`}
          >
            Reverted
          </span>
        )}
        {report.batchReview && <StewardReviewBadge review={report.batchReview} />}
        {canClearBatchReview && report.batchReview?.target_kind === 'batch' && (
          <button
            type="button"
            className={cx(wikiPanelStyles, 'wiki-review-undo-btn')}
            aria-label={`${KINLOOM_VOCABULARY.stewardship.clearReviewAria} for batch ${groupBatchId}`}
            disabled={busyKey !== null}
            onClick={() => {
              void onClearBatchReview(groupBatchId);
            }}
          >
            {KINLOOM_VOCABULARY.stewardship.clearReview}
          </button>
        )}
      </div>
      {report.touchedRecords.length > 0 && (
        <div className={cx(wikiPanelStyles, 'wiki-touched-strip')}>
          <span className={cx(wikiPanelStyles, 'wiki-touched-label')}>Records touched:</span>
          {report.touchedRecords.map((rec) =>
            rec.to ? (
              <Link key={rec.key} to={rec.to} className={cx(wikiPanelStyles, 'wiki-entity-link')}>
                {rec.label}
              </Link>
            ) : (
              <span key={rec.key} className={cx(wikiPanelStyles, 'wiki-panel-meta')}>
                {rec.label}
              </span>
            )
          )}
          {extraTouchedCount > 0 && (
            <span className={cx(wikiPanelStyles, 'wiki-panel-meta')}>+{extraTouchedCount} more</span>
          )}
        </div>
      )}
    </div>
  );
};

const BatchActionsBar: React.FC<{
  readonly groupBatchId: string;
  readonly loadedCount: number;
  readonly hasBatchReview: boolean;
  readonly batchExpanded: boolean;
  readonly canReviewBatch: boolean;
  readonly busyKey: string | null;
  readonly toggleBtnRef: React.RefObject<HTMLButtonElement | null>;
  readonly revertTrigger: React.ReactNode;
  readonly onMarkBatchReviewed: (batchId: string) => Promise<void>;
  readonly onToggleBatchExpanded: (batchId: string, currentlyExpanded: boolean) => void;
}> = ({
  groupBatchId,
  loadedCount,
  hasBatchReview,
  batchExpanded,
  canReviewBatch,
  busyKey,
  toggleBtnRef,
  revertTrigger,
  onMarkBatchReviewed,
  onToggleBatchExpanded,
}) => {
  const revNoun = loadedCount === 1 ? 'change' : 'changes';
  const toggleLabel = batchExpanded
    ? `Hide ${loadedCount} individual record ${revNoun}`
    : `Show ${loadedCount} individual record ${revNoun}`;

  return (
    <div className={cx(wikiPanelStyles, 'wiki-revision-actions')}>
      {canReviewBatch && !hasBatchReview && (
        <button
          type="button"
          className={cx(wikiPanelStyles, 'wiki-review-btn')}
          disabled={busyKey !== null}
          onClick={() => {
            void onMarkBatchReviewed(groupBatchId);
          }}
        >
          {busyKey === `review:batch:${groupBatchId}`
            ? KINLOOM_VOCABULARY.stewardship.markingReviewed
            : KINLOOM_VOCABULARY.stewardship.markReviewed}
        </button>
      )}
      <button
        ref={toggleBtnRef}
        type="button"
        className={cx(controlStyles, 'pill-btn')}
        aria-expanded={batchExpanded}
        onClick={() => {
          onToggleBatchExpanded(groupBatchId, batchExpanded);
        }}
      >
        {toggleLabel}
      </button>
      {revertTrigger}
    </div>
  );
};

export interface RevisionBatchGroupCardProps {
  readonly group: FeedGroup;
  readonly groupBatchId: string;
  readonly groupWarnings: readonly DuplicateEventWarning[];
  readonly batchExpanded: boolean;
  readonly expandedId: number | null;
  readonly canRevertBatch: boolean;
  readonly canRevertRevision: boolean;
  readonly canReviewRevision: boolean;
  readonly canReviewBatch: boolean;
  readonly canClearBatchReview: boolean;
  readonly busyKey: string | null;
  readonly pendingConfirm: PendingRevertConfirm | null;
  readonly entityLinkByKey: ReadonlyMap<string, ResolvedEntityLink>;
  readonly peopleById?: ReadonlyMap<string, Person> | undefined;
  readonly sourcesById?: ReadonlyMap<string, SourceRecord> | undefined;
  readonly statusBannerRef?: React.RefObject<HTMLElement | null> | undefined;
  readonly onToggleBatchExpanded: (batchId: string, currentlyExpanded: boolean) => void;
  readonly onToggleRevisionExpand: (revisionId: number) => void;
  readonly onRequestRevertBatch: (batchId: string, count: number) => void;
  readonly onRequestRevertRevision: (rev: RevisionRecord) => void;
  readonly onCancelRevert: () => void;
  readonly onConfirmRevertBatch: (batchId: string) => Promise<void>;
  readonly onConfirmRevertRevision: (rev: RevisionRecord) => Promise<void>;
  readonly onMarkBatchReviewed: (batchId: string) => Promise<void>;
  readonly onClearBatchReview: (batchId: string) => Promise<void>;
  readonly onMarkRevisionReviewed: (rev: RevisionRecord) => Promise<void>;
  readonly onClearRevisionReview: (rev: RevisionRecord) => Promise<void>;
}

export const RevisionBatchGroupCard: React.FC<RevisionBatchGroupCardProps> = ({
  group,
  groupBatchId,
  groupWarnings,
  batchExpanded,
  expandedId,
  canRevertBatch,
  canRevertRevision,
  canReviewRevision,
  canReviewBatch,
  canClearBatchReview,
  busyKey,
  pendingConfirm,
  entityLinkByKey,
  peopleById,
  sourcesById,
  statusBannerRef,
  onToggleBatchExpanded,
  onToggleRevisionExpand,
  onRequestRevertBatch,
  onRequestRevertRevision,
  onCancelRevert,
  onConfirmRevertBatch,
  onConfirmRevertRevision,
  onMarkBatchReviewed,
  onClearBatchReview,
  onMarkRevisionReviewed,
  onClearRevisionReview,
}) => {
  const toggleBtnRef = useRef<HTMLButtonElement | null>(null);
  const first = group.revisions[0];
  if (!first) {
    return null;
  }

  const report = formatBatchReportSummary(group.revisions, entityLinkByKey);
  const headline = group.batchMeta?.title?.trim() ? group.batchMeta.title : report.headline;
  const loadedCount = group.revisions.length;
  const totalRevisionCount = Math.max(group.totalRevisionCount, loadedCount);
  const revertedAt = group.batchMeta?.reverted_at ?? null;
  const confirmingBatch = pendingConfirm?.kind === 'batch' && pendingConfirm.batchId === groupBatchId;
  const revNoun = totalRevisionCount === 1 ? 'change' : 'changes';

  return (
    <section
      data-batch-id={groupBatchId}
      data-batch-group-id={group.batchGroupId ?? undefined}
      className={cx(layoutStyles, 'place-map-box wiki-batch-group')}
    >
      <InlineConfirmAction
        open={confirmingBatch}
        showTrigger={canRevertBatch && revertedAt === null}
        triggerLabel={busyKey === group.key ? 'Reverting Batch…' : 'Revert Entire Batch'}
        confirmLabel="Confirm Batch Revert"
        triggerDisabled={busyKey !== null}
        confirmDisabled={busyKey !== null}
        cancelDisabled={busyKey !== null}
        message={
          <>
            Revert all <strong>{totalRevisionCount}</strong> {revNoun} in this update? This appends new revert
            revisions without deleting history.
          </>
        }
        fallbackFocusTargets={statusBannerRef ? [statusBannerRef, toggleBtnRef] : [toggleBtnRef]}
        onOpen={() => {
          onRequestRevertBatch(groupBatchId, totalRevisionCount);
        }}
        onCancel={onCancelRevert}
        onConfirm={() => onConfirmRevertBatch(groupBatchId)}
      >
        {({ trigger, banner }) => (
          <>
            <div className={cx(wikiPanelStyles, 'wiki-batch-header')}>
              <BatchHeaderMain
                first={first}
                groupBatchId={groupBatchId}
                headline={headline}
                changeKind={group.changeKind}
                loadedCount={loadedCount}
                totalRevisionCount={totalRevisionCount}
                revertedAt={revertedAt}
                report={report}
                canClearBatchReview={canClearBatchReview}
                busyKey={busyKey}
                onClearBatchReview={onClearBatchReview}
              />
              <BatchActionsBar
                groupBatchId={groupBatchId}
                loadedCount={loadedCount}
                hasBatchReview={Boolean(report.batchReview)}
                batchExpanded={batchExpanded}
                canReviewBatch={canReviewBatch}
                busyKey={busyKey}
                toggleBtnRef={toggleBtnRef}
                revertTrigger={trigger}
                onMarkBatchReviewed={onMarkBatchReviewed}
                onToggleBatchExpanded={onToggleBatchExpanded}
              />
            </div>

            <DuplicateEventWarningList warnings={groupWarnings} />

            {banner}
          </>
        )}
      </InlineConfirmAction>

      {batchExpanded && (
        <>
          {group.batchMeta?.notes && (
            <p className={cx(changesStyles, 'batch-notes')}>{group.batchMeta.notes}</p>
          )}
          <div className={cx(wikiPanelStyles, 'wiki-revision-list')}>
            {group.revisions.map((rev) => (
              <RevisionFeedItem
                key={rev.revision_id}
                rev={rev}
                standalone={false}
                isExpanded={expandedId === rev.revision_id}
                canRevert={canRevertRevision}
                canReview={canReviewRevision}
                busyKey={busyKey}
                pendingConfirm={pendingConfirm}
                entityLinkByKey={entityLinkByKey}
                peopleById={peopleById}
                sourcesById={sourcesById}
                statusBannerRef={statusBannerRef}
                onToggleExpand={onToggleRevisionExpand}
                onRequestRevert={onRequestRevertRevision}
                onCancelRevert={onCancelRevert}
                onConfirmRevert={onConfirmRevertRevision}
                onMarkReviewed={onMarkRevisionReviewed}
                onClearReview={onClearRevisionReview}
              />
            ))}
          </div>
          <div className={cx(wikiPanelStyles, 'wiki-ledger-ref')}>
            Batch ledger reference:{' '}
            <code translate="no" title={groupBatchId}>
              {middleTruncateId(groupBatchId, 32)}
            </code>
          </div>
        </>
      )}
    </section>
  );
};
