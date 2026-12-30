import type { Person, RevisionRecord, SourceRecord } from '@kinloom/core';
import type React from 'react';
import { Link } from 'react-router-dom';
import { RevisionDiffView } from '../../components/wiki/RevisionDiffView.js';
import { AuthorPill, CitationBadge, StewardReviewBadge } from '../../components/wiki/WikiBadges.js';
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
import type { ResolvedEntityLink } from './recentChangesViewModel.js';

function readStringProperty(record: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' ? value : null;
}

export function resolveRevisionHeadlineHref(
  rev: RevisionRecord,
  entityLinkByKey: ReadonlyMap<string, ResolvedEntityLink>
): string | null {
  const resolvedLink = entityLinkByKey.get(`${rev.entity_type}:${rev.entity_id}`);
  if (resolvedLink?.to) {
    return resolvedLink.to;
  }
  const payload = rev.after_json ?? rev.before_json;
  if (rev.entity_type !== 'kinship_edge' || !payload) {
    return null;
  }
  const fromId = readStringProperty(payload, 'from');
  const fromHref = fromId ? (entityLinkByKey.get(`person:${fromId}`)?.to ?? null) : null;
  if (fromHref) {
    return fromHref;
  }
  const toId = readStringProperty(payload, 'to');
  return toId ? (entityLinkByKey.get(`person:${toId}`)?.to ?? null) : null;
}

export interface RevisionMainColumnProps {
  readonly rev: RevisionRecord;
  readonly standalone: boolean;
  readonly headline: string;
  readonly headlineHref: string | null;
  readonly showReviewStamp: boolean;
  readonly canClearDirectReview: boolean;
  readonly busyKey: string | null;
  readonly onClearReview?: ((rev: RevisionRecord) => Promise<void>) | undefined;
}

export const RevisionMainColumn: React.FC<RevisionMainColumnProps> = ({
  rev,
  standalone,
  headline,
  headlineHref,
  showReviewStamp,
  canClearDirectReview,
  busyKey,
  onClearReview,
}) => (
  <div className={cx(wikiPanelStyles, 'wiki-revision-main')}>
    <div className={cx(wikiPanelStyles, 'wiki-report-headline-row')}>
      <h3 className={cx(wikiPanelStyles, 'wiki-report-headline')}>
        {headlineHref ? (
          <Link to={headlineHref} className={cx(wikiPanelStyles, 'wiki-entity-link')}>
            {headline}
          </Link>
        ) : (
          headline
        )}
      </h3>
    </div>
    <div className={cx(wikiPanelStyles, 'wiki-revision-summary')}>{rev.summary}</div>
    <div className={cx(wikiPanelStyles, 'wiki-revision-topline')}>
      {standalone && <AuthorPill authorType={rev.author_type} authorName={rev.author_name} />}
      {rev.action !== 'delete' && rev.action !== 'revert' && (
        <CitationBadge hasPrimarySource={rev.has_primary_source} />
      )}
      {showReviewStamp && rev.review && <StewardReviewBadge review={rev.review} />}
      {canClearDirectReview && (
        <button
          type="button"
          className={cx(wikiPanelStyles, 'wiki-review-undo-btn')}
          aria-label={`${KINLOOM_VOCABULARY.stewardship.clearReviewAria} for revision ${rev.revision_id}`}
          disabled={busyKey !== null}
          onClick={() => {
            void onClearReview?.(rev);
          }}
        >
          {KINLOOM_VOCABULARY.stewardship.clearReview}
        </button>
      )}
    </div>
    {standalone && (
      <div className={cx(wikiPanelStyles, 'wiki-revision-time')}>
        <time dateTime={rev.created_at} title={formatExactTimestampTitle(rev.created_at)}>
          {formatArchivalTimestamp(rev.created_at)}
        </time>
      </div>
    )}
  </div>
);

export interface RevisionFeedActionsProps {
  readonly rev: RevisionRecord;
  readonly isExpanded: boolean;
  readonly canRevert: boolean;
  readonly canReview: boolean;
  readonly confirmingRev: boolean;
  readonly busyKey: string | null;
  readonly onToggleExpand: (revisionId: number) => void;
  readonly onRequestRevert: (rev: RevisionRecord) => void;
  readonly onMarkReviewed?: ((rev: RevisionRecord) => Promise<void>) | undefined;
}

export const RevisionFeedActions: React.FC<RevisionFeedActionsProps> = ({
  rev,
  isExpanded,
  canRevert,
  canReview,
  confirmingRev,
  busyKey,
  onToggleExpand,
  onRequestRevert,
  onMarkReviewed,
}) => (
  <div className={cx(wikiPanelStyles, 'wiki-revision-actions')}>
    {canReview && !rev.review && onMarkReviewed && (
      <button
        type="button"
        className={cx(wikiPanelStyles, 'wiki-review-btn')}
        title="Marks this change reviewed by you. Sends no notification and can be cleared anytime."
        disabled={busyKey !== null}
        onClick={() => {
          void onMarkReviewed(rev);
        }}
      >
        {busyKey === `review:rev:${rev.revision_id}`
          ? KINLOOM_VOCABULARY.stewardship.markingReviewed
          : KINLOOM_VOCABULARY.stewardship.markReviewed}
      </button>
    )}
    <button
      type="button"
      className={cx(controlStyles, 'pill-btn')}
      aria-expanded={isExpanded}
      onClick={() => {
        onToggleExpand(rev.revision_id);
      }}
    >
      {isExpanded ? 'Hide Diff' : 'View Diff'}
    </button>
    {canRevert && !confirmingRev && (
      <button
        type="button"
        className={joinClasses(cx(controlStyles, 'pill-btn'), cx(wikiFormStyles, 'wiki-danger-btn'))}
        disabled={busyKey !== null}
        onClick={() => {
          onRequestRevert(rev);
        }}
      >
        {busyKey === `rev:${rev.revision_id}` ? 'Reverting…' : 'Revert'}
      </button>
    )}
  </div>
);

export interface RevisionConfirmRevertBannerProps {
  readonly rev: RevisionRecord;
  readonly headline: string;
  readonly busyKey: string | null;
  readonly onCancelRevert: () => void;
  readonly onConfirmRevert: (rev: RevisionRecord) => Promise<void>;
}

export const RevisionConfirmRevertBanner: React.FC<RevisionConfirmRevertBannerProps> = ({
  rev,
  headline,
  busyKey,
  onCancelRevert,
  onConfirmRevert,
}) => {
  const promptText =
    rev.action === 'create'
      ? `Revert this addition (${headline})? This hides the record from the archive in a new revert revision; history stays intact.`
      : rev.action === 'delete'
        ? `Restore this removed record (${headline})? This creates a new revert revision making it visible again.`
        : `Revert this change (${headline})? This restores the version before r${rev.revision_id} in a new revision and overwrites any newer edits to this record.`;
  const confirmLabel =
    rev.action === 'create'
      ? 'Hide Record'
      : rev.action === 'delete'
        ? 'Restore Record'
        : `Revert r${rev.revision_id}`;
  return (
    <div className={cx(wikiPanelStyles, 'wiki-confirm-inline')} role="alert">
      <p className={cx(wikiPanelStyles, 'wiki-confirm-inline-text')}>{promptText}</p>
      <div className={cx(wikiPanelStyles, 'wiki-inline-actions')}>
        <button
          type="button"
          className={joinClasses(cx(controlStyles, 'pill-btn'), cx(wikiFormStyles, 'wiki-danger-btn'))}
          disabled={busyKey !== null}
          onClick={() => {
            void onConfirmRevert(rev);
          }}
        >
          {confirmLabel}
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

export interface RevisionDiffDrawerProps {
  readonly rev: RevisionRecord;
  readonly entityRefText: string;
  readonly peopleById?: ReadonlyMap<string, Person> | undefined;
  readonly sourcesById?: ReadonlyMap<string, SourceRecord> | undefined;
}

export const RevisionDiffDrawer: React.FC<RevisionDiffDrawerProps> = ({
  rev,
  entityRefText,
  peopleById,
  sourcesById,
}) => (
  <div className={cx(wikiPanelStyles, 'wiki-revision-diff-body')}>
    <RevisionDiffView
      before={rev.before_json}
      after={rev.after_json}
      beforeLabel="Before"
      afterLabel="After"
      peopleById={peopleById}
      sourcesById={sourcesById}
    />
    <div className={cx(wikiPanelStyles, 'wiki-ledger-ref')}>
      Archive ledger reference: <code translate="no">r{rev.revision_id}</code> ·{' '}
      <code translate="no" title={entityRefText}>
        {middleTruncateId(entityRefText, 36)}
      </code>
    </div>
  </div>
);
