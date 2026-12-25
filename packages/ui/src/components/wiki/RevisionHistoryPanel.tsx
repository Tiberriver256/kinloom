import type { EntityType, Person, RevisionRecord, SourceRecord } from '@kinloom/core';
import { asRevisionId } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { cx } from '../../lib/cx.js';
import {
  formatArchivalTimestamp,
  formatExactTimestampTitle,
  middleTruncateId,
} from '../../lib/formatTimestamp.js';
import controlStyles from '../../styles/Controls.module.css';
import { InlineConfirmAction } from './InlineConfirmAction.js';
import { RevisionDiffView } from './RevisionDiffView.js';
import { AuthorPill, CitationBadge } from './WikiBadges.js';
import wikiPanelStyles from './WikiPanels.module.css';

export interface RevisionHistoryPanelProps {
  entityType: EntityType;
  entityId: string;
  initialRevisions?: readonly RevisionRecord[];
  onReverted?: () => void;
}

const RevisionHistoryRow: React.FC<{
  readonly rev: RevisionRecord;
  readonly isExpanded: boolean;
  readonly canRevert: boolean;
  readonly isConfirming: boolean;
  readonly revertingId: number | null;
  readonly statusBannerRef: React.RefObject<HTMLOutputElement | null>;
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly sourcesById: ReadonlyMap<string, SourceRecord>;
  readonly onToggleExpand: (revisionId: number) => void;
  readonly onOpenConfirm: (revisionId: number) => void;
  readonly onCancelConfirm: () => void;
  readonly onRevert: (rev: RevisionRecord) => Promise<void>;
}> = ({
  rev,
  isExpanded,
  canRevert,
  isConfirming,
  revertingId,
  statusBannerRef,
  peopleById,
  sourcesById,
  onToggleExpand,
  onOpenConfirm,
  onCancelConfirm,
  onRevert,
}) => {
  const viewDiffBtnRef = useRef<HTMLButtonElement | null>(null);

  return (
    <article className={cx(wikiPanelStyles, 'wiki-revision-item')}>
      <InlineConfirmAction
        open={isConfirming}
        showTrigger={canRevert}
        triggerLabel={revertingId === rev.revision_id ? 'Reverting…' : 'Undo / Revert'}
        confirmLabel="Confirm Revert"
        triggerDisabled={revertingId !== null}
        confirmDisabled={revertingId !== null}
        cancelDisabled={revertingId !== null}
        message={
          <>
            Revert revision <code translate="no">r{rev.revision_id}</code>? This appends a new revision
            restoring the prior version.
          </>
        }
        fallbackFocusTargets={[statusBannerRef, viewDiffBtnRef]}
        onOpen={() => {
          onOpenConfirm(rev.revision_id);
        }}
        onCancel={onCancelConfirm}
        onConfirm={() => onRevert(rev)}
      >
        {({ trigger, banner }) => (
          <>
            <div className={cx(wikiPanelStyles, 'wiki-revision-row')}>
              <div className={cx(wikiPanelStyles, 'wiki-revision-main')}>
                <div className={cx(wikiPanelStyles, 'wiki-revision-topline')}>
                  <code translate="no" className={cx(wikiPanelStyles, 'wiki-rev-id')}>
                    r{rev.revision_id}
                  </code>
                  <span className={cx(wikiPanelStyles, `wiki-action-tag action-${rev.action}`)}>
                    {rev.action}
                  </span>
                  <AuthorPill authorType={rev.author_type} authorName={rev.author_name} />
                  <CitationBadge hasPrimarySource={rev.has_primary_source} />
                  {rev.batch_id && (
                    <code
                      translate="no"
                      title={`batch:${rev.batch_id}`}
                      className={cx(wikiPanelStyles, 'wiki-batch-chip')}
                    >
                      batch:{middleTruncateId(rev.batch_id, 24)}
                    </code>
                  )}
                </div>
                <div className={cx(wikiPanelStyles, 'wiki-revision-summary')}>{rev.summary}</div>
                <div className={cx(wikiPanelStyles, 'wiki-revision-time')}>
                  <time dateTime={rev.created_at} title={formatExactTimestampTitle(rev.created_at)}>
                    {formatArchivalTimestamp(rev.created_at)}
                  </time>
                </div>
              </div>

              <div className={cx(wikiPanelStyles, 'wiki-revision-actions')}>
                <button
                  ref={viewDiffBtnRef}
                  type="button"
                  className={cx(controlStyles, 'pill-btn')}
                  aria-expanded={isExpanded}
                  onClick={() => {
                    onToggleExpand(rev.revision_id);
                  }}
                >
                  {isExpanded ? 'Hide Diff' : 'View Diff'}
                </button>
                {trigger}
              </div>
            </div>

            {banner}
          </>
        )}
      </InlineConfirmAction>

      {isExpanded && (
        <div className={cx(wikiPanelStyles, 'wiki-revision-diff-body')}>
          <RevisionDiffView
            before={rev.before_json}
            after={rev.after_json}
            beforeLabel={rev.parent_revision_id ? `r${rev.parent_revision_id}` : 'Before'}
            afterLabel={`r${rev.revision_id}`}
            peopleById={peopleById}
            sourcesById={sourcesById}
          />
        </div>
      )}
    </article>
  );
};

export const RevisionHistoryPanel: React.FC<RevisionHistoryPanelProps> = ({
  entityType,
  entityId,
  initialRevisions,
  onReverted,
}) => {
  const { dataSource, capabilities, peopleById, sourcesById, reloadArchive } = useArchiveData();
  const [revisions, setRevisions] = useState<readonly RevisionRecord[]>(initialRevisions ?? []);
  const [loading, setLoading] = useState<boolean>(initialRevisions === undefined);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(initialRevisions?.[0]?.revision_id ?? null);
  const [revertingId, setRevertingId] = useState<number | null>(null);
  const [confirmingRevertId, setConfirmingRevertId] = useState<number | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const statusBannerRef = useRef<HTMLOutputElement | null>(null);

  const loadRevisions = useCallback(async (): Promise<void> => {
    if (!dataSource.listRevisions) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await dataSource.listRevisions({
        entity_type: entityType,
        entity_id: entityId,
        limit: 50,
      });
      setRevisions(res.items);
      if (res.items.length > 0 && expandedId === null) {
        setExpandedId(res.items[0]?.revision_id ?? null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [dataSource, entityType, entityId, expandedId]);

  useEffect(() => {
    if (initialRevisions !== undefined) {
      return;
    }
    void loadRevisions();
  }, [initialRevisions, loadRevisions]);

  const handleRevert = async (rev: RevisionRecord): Promise<void> => {
    if (!dataSource.revertRevision) {
      return;
    }
    setRevertingId(rev.revision_id);
    setConfirmingRevertId(null);
    setError(null);
    setStatusMessage(null);
    try {
      const res = await dataSource.revertRevision(
        asRevisionId(rev.revision_id),
        `Undo r${rev.revision_id}: ${rev.summary}`
      );
      setStatusMessage(`Reverted r${rev.revision_id} in new revision r${res.revision.revision_id}.`);
      reloadArchive();
      onReverted?.();
      await loadRevisions();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRevertingId(null);
    }
  };

  const canRevert = Boolean(capabilities.canEdit && dataSource.revertRevision);

  return (
    <section className={cx(wikiPanelStyles, 'wiki-panel')} aria-label="Revision history">
      <div className={cx(wikiPanelStyles, 'wiki-panel-header')}>
        <h2>Revision History</h2>
        <span className={cx(wikiPanelStyles, 'wiki-panel-meta')}>
          {revisions.length} revision{revisions.length === 1 ? '' : 's'}
        </span>
      </div>

      {statusMessage && (
        <output
          ref={statusBannerRef}
          tabIndex={-1}
          className={cx(wikiPanelStyles, 'wiki-status-banner is-success')}
          aria-live="polite"
        >
          {statusMessage}
        </output>
      )}
      {error && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
          {error}
        </div>
      )}
      {loading && <p className={cx(controlStyles, 'empty-ring-note')}>Loading revision history…</p>}
      {!loading && revisions.length === 0 && (
        <p className={cx(controlStyles, 'empty-ring-note')}>
          No revisions have been recorded for this record yet.
        </p>
      )}

      <div className={cx(wikiPanelStyles, 'wiki-revision-list')}>
        {revisions.map((rev) => (
          <RevisionHistoryRow
            key={rev.revision_id}
            rev={rev}
            isExpanded={expandedId === rev.revision_id}
            canRevert={canRevert}
            isConfirming={confirmingRevertId === rev.revision_id}
            revertingId={revertingId}
            statusBannerRef={statusBannerRef}
            peopleById={peopleById}
            sourcesById={sourcesById}
            onToggleExpand={(revisionId) => {
              setExpandedId(expandedId === revisionId ? null : revisionId);
            }}
            onOpenConfirm={(revisionId) => {
              setConfirmingRevertId(revisionId);
            }}
            onCancelConfirm={() => {
              setConfirmingRevertId(null);
            }}
            onRevert={handleRevert}
          />
        ))}
      </div>
    </section>
  );
};
