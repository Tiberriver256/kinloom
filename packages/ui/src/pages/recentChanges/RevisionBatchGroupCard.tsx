import {
  type DuplicateEventWarning,
  formatBatchReportSummary,
  type Person,
  type RevisionRecord,
  type SourceRecord,
  type StewardReviewStamp,
} from '@kinloom/core';
import type { ChangeKind } from '@kinloom/core/changesets';
import type React from 'react';
import { Link } from 'react-router-dom';
import { AuthorPill, StewardReviewBadge } from '../../components/wiki/WikiBadges.js';
import wikiFormStyles from '../../components/wiki/WikiForms.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { cx, joinClasses } from '../../lib/cx.js';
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
import { DuplicateEventWarningList, RevisionFeedItem } from './RevisionFeedItem.js';
import {
  type FeedGroup,
  isFeedGroupReviewed,
  type PendingRevertConfirm,
  type ResolvedEntityLink,
} from './recentChangesViewModel.js';

type BatchReportSummary = ReturnType<typeof formatBatchReportSummary>;

function resolveGroupDisplayReview(group: FeedGroup, report: BatchReportSummary): StewardReviewStamp | null {
  if (!isFeedGroupReviewed(group) || !report.batchReview) {
    return null;
  }
  const distinctReviewers = new Set(
    group.revisions
      .map((rev) => rev.review?.reviewer_name?.trim())
      .filter((name): name is string => Boolean(name))
  );
  if (distinctReviewers.size > 1) {
    return {
      ...report.batchReview,
      reviewer_name: `${distinctReviewers.size} stewards`,
      note: null,
    };
  }
  return report.batchReview;
}

const BatchHeaderMain: React.FC<{
  readonly first: RevisionRecord;
  readonly groupBatchId: string;
  readonly chunkBatchIds: readonly string[];
  readonly headline: string;
  readonly changeKind: ChangeKind | null;
  readonly loadedCount: number;
  readonly totalRevisionCount: number;
  readonly revertedAt: string | null;
  readonly report: BatchReportSummary;
  readonly displayReview: StewardReviewStamp | null;
  readonly canClearBatchReview: boolean;
  readonly busyKey: string | null;
  readonly onClearBatchReview: (batchId: string, chunkBatchIds: readonly string[]) => Promise<void>;
}> = ({
  first,
  groupBatchId,
  chunkBatchIds,
  headline,
  changeKind,
  loadedCount,
  totalRevisionCount,
  revertedAt,
  report,
  displayReview,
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
        {displayReview && <StewardReviewBadge review={displayReview} />}
        {canClearBatchReview && displayReview?.target_kind === 'batch' && (
          <button
            type="button"
            className={cx(wikiPanelStyles, 'wiki-review-undo-btn')}
            aria-label={`${KINLOOM_VOCABULARY.stewardship.clearReviewAria} for batch ${groupBatchId}`}
            disabled={busyKey !== null}
            onClick={() => {
              void onClearBatchReview(groupBatchId, chunkBatchIds);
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
  readonly groupKey: string;
  readonly groupBatchId: string;
  readonly chunkBatchIds: readonly string[];
  readonly isAgentBatch: boolean;
  readonly loadedCount: number;
  readonly totalRevisionCount: number;
  readonly isReverted: boolean;
  readonly hasBatchReview: boolean;
  readonly batchExpanded: boolean;
  readonly canReviewBatch: boolean;
  readonly canRevertBatch: boolean;
  readonly confirmingBatch: boolean;
  readonly busyKey: string | null;
  readonly onMarkBatchReviewed: (batchId: string, chunkBatchIds: readonly string[]) => Promise<void>;
  readonly onToggleBatchExpanded: (batchId: string, currentlyExpanded: boolean) => void;
  readonly onRequestRevertBatch: (batchId: string, chunkBatchIds: readonly string[], count: number) => void;
}> = ({
  groupKey,
  groupBatchId,
  chunkBatchIds,
  isAgentBatch,
  loadedCount,
  totalRevisionCount,
  isReverted,
  hasBatchReview,
  batchExpanded,
  canReviewBatch,
  canRevertBatch,
  confirmingBatch,
  busyKey,
  onMarkBatchReviewed,
  onToggleBatchExpanded,
  onRequestRevertBatch,
}) => {
  const revNoun = loadedCount === 1 ? 'change' : 'changes';
  const totalNoun = totalRevisionCount === 1 ? 'change' : 'changes';
  const toggleLabel = batchExpanded
    ? `Hide ${loadedCount} individual record ${revNoun}`
    : `Show ${loadedCount} individual record ${revNoun}`;
  const reviewTooltip = isAgentBatch
    ? 'Marks this batch reviewed by you and allows it in the next Weekly Family Update email. Sends no immediate notification.'
    : 'Marks this batch reviewed by you. Sends no notification and can be cleared anytime.';

  return (
    <div className={cx(wikiPanelStyles, 'wiki-revision-actions')}>
      {canReviewBatch && !hasBatchReview && (
        <button
          type="button"
          className={cx(wikiPanelStyles, 'wiki-review-btn')}
          title={reviewTooltip}
          disabled={busyKey !== null}
          onClick={() => {
            void onMarkBatchReviewed(groupBatchId, chunkBatchIds);
          }}
        >
          {busyKey === `review:batch:${groupBatchId}`
            ? KINLOOM_VOCABULARY.stewardship.markingReviewed
            : KINLOOM_VOCABULARY.stewardship.markReviewed}
        </button>
      )}
      <button
        type="button"
        className={cx(controlStyles, 'pill-btn')}
        aria-expanded={batchExpanded}
        onClick={() => {
          onToggleBatchExpanded(groupBatchId, batchExpanded);
        }}
      >
        {toggleLabel}
      </button>
      {canRevertBatch && !confirmingBatch && !isReverted && (
        <button
          type="button"
          className={joinClasses(cx(controlStyles, 'pill-btn'), cx(wikiFormStyles, 'wiki-danger-btn'))}
          disabled={busyKey !== null}
          onClick={() => {
            onRequestRevertBatch(groupBatchId, chunkBatchIds, totalRevisionCount);
          }}
        >
          {busyKey === groupKey || busyKey === `batch:${groupBatchId}`
            ? 'Reverting Batch…'
            : `Revert Batch (${totalRevisionCount} ${totalNoun})`}
        </button>
      )}
    </div>
  );
};

const BatchConfirmRevertBanner: React.FC<{
  readonly groupBatchId: string;
  readonly chunkBatchIds: readonly string[];
  readonly revisionCount: number;
  readonly busyKey: string | null;
  readonly onConfirmRevertBatch: (batchId: string, chunkBatchIds: readonly string[]) => Promise<void>;
  readonly onCancelRevert: () => void;
}> = ({ groupBatchId, chunkBatchIds, revisionCount, busyKey, onConfirmRevertBatch, onCancelRevert }) => {
  const revNoun = revisionCount === 1 ? 'change' : 'changes';
  return (
    <div className={cx(wikiPanelStyles, 'wiki-confirm-inline')} role="alert">
      <p className={cx(wikiPanelStyles, 'wiki-confirm-inline-text')}>
        Revert all <strong>{revisionCount}</strong> {revNoun} in this batch? This creates new revert revisions
        without deleting history, restores prior versions, removes records created in this batch, and
        overwrites any newer edits to those records.
      </p>
      <div className={cx(wikiPanelStyles, 'wiki-inline-actions')}>
        <button
          type="button"
          className={joinClasses(cx(controlStyles, 'pill-btn'), cx(wikiFormStyles, 'wiki-danger-btn'))}
          disabled={busyKey !== null}
          onClick={() => {
            void onConfirmRevertBatch(groupBatchId, chunkBatchIds);
          }}
        >
          Revert {revisionCount} {revNoun}
        </button>
        <button
          type="button"
          className={cx(controlStyles, 'pill-btn')}
          disabled={busyKey !== null}
          onClick={onCancelRevert}
        >
          Cancel
        </button>
      </div>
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
  readonly onToggleBatchExpanded: (batchId: string, currentlyExpanded: boolean) => void;
  readonly onToggleRevisionExpand: (revisionId: number) => void;
  readonly onRequestRevertBatch: (batchId: string, chunkBatchIds: readonly string[], count: number) => void;
  readonly onRequestRevertRevision: (rev: RevisionRecord) => void;
  readonly onCancelRevert: () => void;
  readonly onConfirmRevertBatch: (batchId: string, chunkBatchIds: readonly string[]) => Promise<void>;
  readonly onConfirmRevertRevision: (rev: RevisionRecord) => Promise<void>;
  readonly onMarkBatchReviewed: (batchId: string, chunkBatchIds: readonly string[]) => Promise<void>;
  readonly onClearBatchReview: (batchId: string, chunkBatchIds: readonly string[]) => Promise<void>;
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
  const first = group.revisions[0];
  if (!first) {
    return null;
  }

  const report = formatBatchReportSummary(group.revisions, entityLinkByKey);
  const displayReview = resolveGroupDisplayReview(group, report);
  const headline = group.batchMeta?.title?.trim() ? group.batchMeta.title : report.headline;
  const loadedCount = group.revisions.length;
  const totalRevisionCount = Math.max(group.totalRevisionCount, loadedCount);
  const revertedAt = group.batchMeta?.reverted_at ?? null;
  const confirmingBatch = pendingConfirm?.kind === 'batch' && pendingConfirm.batchId === groupBatchId;
  const chunkBatchIds = group.chunkBatchIds.length > 0 ? group.chunkBatchIds : [groupBatchId];

  return (
    <section
      data-batch-id={groupBatchId}
      data-batch-group-id={group.batchGroupId ?? undefined}
      className={cx(layoutStyles, 'place-map-box wiki-batch-group')}
    >
      <div className={cx(wikiPanelStyles, 'wiki-batch-header')}>
        <BatchHeaderMain
          first={first}
          groupBatchId={groupBatchId}
          chunkBatchIds={chunkBatchIds}
          headline={headline}
          changeKind={group.changeKind}
          loadedCount={loadedCount}
          totalRevisionCount={totalRevisionCount}
          revertedAt={revertedAt}
          report={report}
          displayReview={displayReview}
          canClearBatchReview={canClearBatchReview}
          busyKey={busyKey}
          onClearBatchReview={onClearBatchReview}
        />
        <BatchActionsBar
          groupKey={group.key}
          groupBatchId={groupBatchId}
          chunkBatchIds={chunkBatchIds}
          isAgentBatch={first.author_type === 'agent'}
          loadedCount={loadedCount}
          totalRevisionCount={totalRevisionCount}
          isReverted={revertedAt !== null}
          hasBatchReview={displayReview !== null}
          batchExpanded={batchExpanded}
          canReviewBatch={canReviewBatch}
          canRevertBatch={canRevertBatch}
          confirmingBatch={confirmingBatch}
          busyKey={busyKey}
          onMarkBatchReviewed={onMarkBatchReviewed}
          onToggleBatchExpanded={onToggleBatchExpanded}
          onRequestRevertBatch={onRequestRevertBatch}
        />
      </div>

      <DuplicateEventWarningList warnings={groupWarnings} />

      {confirmingBatch && (
        <BatchConfirmRevertBanner
          groupBatchId={groupBatchId}
          chunkBatchIds={chunkBatchIds}
          revisionCount={totalRevisionCount}
          busyKey={busyKey}
          onConfirmRevertBatch={onConfirmRevertBatch}
          onCancelRevert={onCancelRevert}
        />
      )}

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
