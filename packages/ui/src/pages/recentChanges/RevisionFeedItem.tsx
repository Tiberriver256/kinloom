import type { Person, RevisionRecord, SourceRecord } from '@kinloom/core';
import type React from 'react';
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { InlineConfirmAction } from '../../components/wiki/InlineConfirmAction.js';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { cx, joinClasses } from '../../lib/cx.js';
import layoutStyles from '../../styles/Layout.module.css';
import { type DuplicateEventWarning, formatRevisionHeadline } from './fieldReportFormatter.js';
import {
  RevisionDiffDrawer,
  RevisionFeedActions,
  RevisionMainColumn,
  resolveRevisionHeadlineHref,
} from './RevisionFeedParts.js';
import type { PendingRevertConfirm, ResolvedEntityLink } from './recentChangesViewModel.js';

export const DuplicateEventWarningList: React.FC<{
  readonly warnings: readonly DuplicateEventWarning[];
}> = ({ warnings }) => {
  const [expanded, setExpanded] = useState(false);

  if (warnings.length === 0) {
    return null;
  }

  const renderWarningCard = (w: DuplicateEventWarning): React.ReactNode => (
    <div key={w.key} className={cx(wikiPanelStyles, 'wiki-status-banner is-warning')} role="status">
      <p>
        <strong>Possible duplicate event detected:</strong> Two <strong>{w.year}</strong> records share{' '}
        <strong>{w.personName}</strong> (<em>&ldquo;{w.firstTitle}&rdquo;</em> and{' '}
        <em>&ldquo;{w.secondTitle}&rdquo;</em>).
      </p>
      {w.personSlug && (
        <div className={cx(wikiPanelStyles, 'wiki-inline-actions')}>
          <Link
            to={`/person/${w.personSlug}?event=${w.firstEventId}`}
            className={cx(wikiPanelStyles, 'wiki-entity-link')}
          >
            Inspect first record →
          </Link>
          <Link
            to={`/person/${w.personSlug}?event=${w.secondEventId}`}
            className={cx(wikiPanelStyles, 'wiki-entity-link')}
          >
            Inspect second record →
          </Link>
        </div>
      )}
    </div>
  );

  if (warnings.length === 1 && warnings[0]) {
    return (
      <div className={cx(wikiPanelStyles, 'wiki-duplicate-warnings')}>{renderWarningCard(warnings[0])}</div>
    );
  }

  return (
    <div className={cx(wikiPanelStyles, 'wiki-duplicate-warnings')}>
      <button
        type="button"
        className={cx(wikiPanelStyles, 'wiki-duplicate-toggle')}
        aria-expanded={expanded}
        onClick={() => {
          setExpanded((prev) => !prev);
        }}
      >
        <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
        <span>{warnings.length} possible duplicate events to inspect</span>
      </button>
      {expanded && (
        <div className={cx(wikiPanelStyles, 'wiki-duplicate-list')}>
          {warnings.map((w) => renderWarningCard(w))}
        </div>
      )}
    </div>
  );
};

export const RevisionFeedItem: React.FC<{
  readonly rev: RevisionRecord;
  readonly standalone: boolean;
  readonly isExpanded: boolean;
  readonly canRevert: boolean;
  readonly canReview: boolean;
  readonly busyKey: string | null;
  readonly pendingConfirm: PendingRevertConfirm | null;
  readonly entityLinkByKey: ReadonlyMap<string, ResolvedEntityLink>;
  readonly peopleById?: ReadonlyMap<string, Person> | undefined;
  readonly sourcesById?: ReadonlyMap<string, SourceRecord> | undefined;
  readonly duplicateWarnings?: readonly DuplicateEventWarning[] | undefined;
  readonly statusBannerRef?: React.RefObject<HTMLElement | null> | undefined;
  readonly onToggleExpand: (revisionId: number) => void;
  readonly onRequestRevert: (rev: RevisionRecord) => void;
  readonly onCancelRevert: () => void;
  readonly onConfirmRevert: (rev: RevisionRecord) => Promise<void>;
  readonly onMarkReviewed?: ((rev: RevisionRecord) => Promise<void>) | undefined;
  readonly onClearReview?: ((rev: RevisionRecord) => Promise<void>) | undefined;
}> = ({
  rev,
  standalone,
  isExpanded,
  canRevert,
  canReview,
  busyKey,
  pendingConfirm,
  entityLinkByKey,
  peopleById,
  sourcesById,
  duplicateWarnings = [],
  statusBannerRef,
  onToggleExpand,
  onRequestRevert,
  onCancelRevert,
  onConfirmRevert,
  onMarkReviewed,
  onClearReview,
}) => {
  const viewDiffBtnRef = useRef<HTMLButtonElement | null>(null);
  const confirmingRev =
    pendingConfirm?.kind === 'revision' && pendingConfirm.rev.revision_id === rev.revision_id;
  const headlineHref = resolveRevisionHeadlineHref(rev, entityLinkByKey);
  const headline = formatRevisionHeadline(rev, entityLinkByKey);
  const hasDirectReview = rev.review?.target_kind === 'revision';
  const showReviewStamp = Boolean(rev.review && (standalone || hasDirectReview));
  const canClearDirectReview = Boolean(canReview && hasDirectReview && onClearReview);
  const entityRefText = `${rev.entity_type}/${rev.entity_id}`;

  return (
    <article
      data-revision-action={rev.action}
      data-entity-ref={entityRefText}
      className={joinClasses(
        standalone && cx(layoutStyles, 'place-map-box'),
        cx(wikiPanelStyles, 'wiki-revision-item')
      )}
    >
      <InlineConfirmAction
        open={confirmingRev}
        showTrigger={canRevert}
        triggerLabel={busyKey === `rev:${rev.revision_id}` ? 'Reverting…' : 'Revert'}
        confirmLabel="Confirm Revert"
        triggerDisabled={busyKey !== null}
        confirmDisabled={busyKey !== null}
        cancelDisabled={busyKey !== null}
        message={`Revert this change (${headline})? This appends a new revert revision without deleting history.`}
        fallbackFocusTargets={statusBannerRef ? [statusBannerRef, viewDiffBtnRef] : [viewDiffBtnRef]}
        onOpen={() => {
          onRequestRevert(rev);
        }}
        onCancel={onCancelRevert}
        onConfirm={() => onConfirmRevert(rev)}
      >
        {({ trigger, banner }) => (
          <>
            <div className={cx(wikiPanelStyles, 'wiki-revision-row')}>
              <RevisionMainColumn
                rev={rev}
                standalone={standalone}
                headline={headline}
                headlineHref={headlineHref}
                showReviewStamp={showReviewStamp}
                canClearDirectReview={canClearDirectReview}
                busyKey={busyKey}
                onClearReview={onClearReview}
              />
              <RevisionFeedActions
                rev={rev}
                isExpanded={isExpanded}
                canReview={canReview}
                busyKey={busyKey}
                viewDiffBtnRef={viewDiffBtnRef}
                revertTrigger={trigger}
                onToggleExpand={onToggleExpand}
                onMarkReviewed={onMarkReviewed}
              />
            </div>

            {standalone && duplicateWarnings.length > 0 && (
              <DuplicateEventWarningList warnings={duplicateWarnings} />
            )}

            {banner}
          </>
        )}
      </InlineConfirmAction>

      {isExpanded && (
        <RevisionDiffDrawer
          rev={rev}
          entityRefText={entityRefText}
          peopleById={peopleById}
          sourcesById={sourcesById}
        />
      )}
    </article>
  );
};
