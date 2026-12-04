import type { Person, RevisionRecord, SourceRecord } from '@kinloom/core';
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
import { type DuplicateEventWarning, formatBatchReportSummary } from './fieldReportFormatter.js';
import { DuplicateEventWarningList, RevisionFeedItem } from './RevisionFeedItem.js';
import type { FeedGroup, PendingRevertConfirm, ResolvedEntityLink } from './recentChangesViewModel.js';

type BatchReportSummary = ReturnType<typeof formatBatchReportSummary>;

const BatchHeaderMain: React.FC<{
  readonly first: RevisionRecord;
  readonly groupBatchId: string;
  readonly report: BatchReportSummary;
  readonly canClearBatchReview: boolean;
  readonly busyKey: string | null;
  readonly onClearBatchReview: (batchId: string) => Promise<void>;
}> = ({ first, groupBatchId, report, canClearBatchReview, busyKey, onClearBatchReview }) => {
  const extraTouchedCount = Math.max(0, report.totalTouchedCount - report.touchedRecords.length);
  return (
    <div className={cx(wikiPanelStyles, 'wiki-batch-main')}>
      <h2 className={cx(wikiPanelStyles, 'wiki-batch-headline')}>{report.headline}</h2>
      <div className={cx(wikiPanelStyles, 'wiki-revision-topline')}>
        <AuthorPill authorType={first.author_type} authorName={first.author_name} />
        <span className={cx(wikiPanelStyles, 'wiki-panel-meta')}>
          <time dateTime={first.created_at} title={formatExactTimestampTitle(first.created_at)}>
            {formatArchivalTimestamp(first.created_at)}
          </time>
        </span>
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
  readonly groupKey: string;
  readonly groupBatchId: string;
  readonly revisionCount: number;
  readonly hasBatchReview: boolean;
  readonly batchExpanded: boolean;
  readonly canReviewBatch: boolean;
  readonly canRevertBatch: boolean;
  readonly confirmingBatch: boolean;
  readonly busyKey: string | null;
  readonly onMarkBatchReviewed: (batchId: string) => Promise<void>;
  readonly onToggleBatchExpanded: (batchId: string, currentlyExpanded: boolean) => void;
  readonly onRequestRevertBatch: (batchId: string, count: number) => void;
}> = ({
  groupKey,
  groupBatchId,
  revisionCount,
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
  const revNoun = revisionCount === 1 ? 'change' : 'changes';
  const toggleLabel = batchExpanded
    ? `Hide ${revisionCount} individual record ${revNoun}`
    : `Show ${revisionCount} individual record ${revNoun}`;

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
        type="button"
        className={cx(controlStyles, 'pill-btn')}
        aria-expanded={batchExpanded}
        onClick={() => {
          onToggleBatchExpanded(groupBatchId, batchExpanded);
        }}
      >
        {toggleLabel}
      </button>
      {canRevertBatch && !confirmingBatch && (
        <button
          type="button"
          className={joinClasses(cx(controlStyles, 'pill-btn'), cx(wikiFormStyles, 'wiki-danger-btn'))}
          disabled={busyKey !== null}
          onClick={() => {
            onRequestRevertBatch(groupBatchId, revisionCount);
          }}
        >
          {busyKey === groupKey ? 'Reverting Batch…' : 'Revert Entire Batch'}
        </button>
      )}
    </div>
  );
};

const BatchConfirmRevertBanner: React.FC<{
  readonly groupBatchId: string;
  readonly revisionCount: number;
  readonly busyKey: string | null;
  readonly onConfirmRevertBatch: (batchId: string) => Promise<void>;
  readonly onCancelRevert: () => void;
}> = ({ groupBatchId, revisionCount, busyKey, onConfirmRevertBatch, onCancelRevert }) => {
  const revNoun = revisionCount === 1 ? 'change' : 'changes';
  return (
    <div className={cx(wikiPanelStyles, 'wiki-confirm-inline')} role="alert">
      <p className={cx(wikiPanelStyles, 'wiki-confirm-inline-text')}>
        Revert all <strong>{revisionCount}</strong> {revNoun} in this research batch? This appends new revert
        revisions without deleting history.
      </p>
      <div className={cx(wikiPanelStyles, 'wiki-inline-actions')}>
        <button
          type="button"
          className={joinClasses(cx(controlStyles, 'pill-btn'), cx(wikiFormStyles, 'wiki-danger-btn'))}
          disabled={busyKey !== null}
          onClick={() => {
            void onConfirmRevertBatch(groupBatchId);
          }}
        >
          Confirm Batch Revert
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
  const confirmingBatch = pendingConfirm?.kind === 'batch' && pendingConfirm.batchId === groupBatchId;

  return (
    <section data-batch-id={groupBatchId} className={cx(layoutStyles, 'place-map-box wiki-batch-group')}>
      <div className={cx(wikiPanelStyles, 'wiki-batch-header')}>
        <BatchHeaderMain
          first={first}
          groupBatchId={groupBatchId}
          report={report}
          canClearBatchReview={canClearBatchReview}
          busyKey={busyKey}
          onClearBatchReview={onClearBatchReview}
        />
        <BatchActionsBar
          groupKey={group.key}
          groupBatchId={groupBatchId}
          revisionCount={group.revisions.length}
          hasBatchReview={Boolean(report.batchReview)}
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
          revisionCount={group.revisions.length}
          busyKey={busyKey}
          onConfirmRevertBatch={onConfirmRevertBatch}
          onCancelRevert={onCancelRevert}
        />
      )}

      {batchExpanded && (
        <>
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
