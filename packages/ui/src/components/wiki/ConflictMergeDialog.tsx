import type { EntityPayload } from '@kinloom/core';
import type React from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import { cx } from '../../lib/cx.js';
import { formatArchivalTimestamp, formatExactTimestampTitle } from '../../lib/formatTimestamp.js';
import type { EntityEditorConflict } from '../../machines/entityEditorMachine.js';
import controlStyles from '../../styles/Controls.module.css';
import { RevisionDiffView } from './RevisionDiffView.js';
import { ConflictBadge } from './WikiBadges.js';
import wikiPanelStyles from './WikiPanels.module.css';

export interface ConflictMergeDialogProps {
  conflict: EntityEditorConflict;
  localDraft: EntityPayload;
  onAcceptServer: () => void;
  onRebaseAndRetry: () => void;
  onRebaseToEdit: () => void;
  onDiscardDraft: () => void;
}

/**
 * HTTP 409 Conflict resolution panel showing server vs local field differences
 * (or server-side deletion notice) with clear conflict resolution actions.
 */
export const ConflictMergeDialog: React.FC<ConflictMergeDialogProps> = ({
  conflict,
  localDraft,
  onAcceptServer,
  onRebaseAndRetry,
  onRebaseToEdit,
  onDiscardDraft,
}) => {
  const inRouter = useInRouterContext();
  const isDeletedOnServer = Boolean(conflict.serverDeletedAt);

  if (isDeletedOnServer) {
    return (
      <section
        className={cx(wikiPanelStyles, 'wiki-conflict-box')}
        role="alert"
        aria-label="Edit conflict resolution"
      >
        <div className={cx(wikiPanelStyles, 'wiki-conflict-header')}>
          <ConflictBadge label={`Record Removed · Server at r${conflict.latestRevisionId}`} />
          <span className={cx(wikiPanelStyles, 'wiki-conflict-meta')}>
            {conflict.lastAuthorName ? `Removed by ${conflict.lastAuthorName}` : 'Removed by another editor'}
            {conflict.lastUpdatedAt && (
              <>
                {' · '}
                <time
                  dateTime={conflict.lastUpdatedAt}
                  title={formatExactTimestampTitle(conflict.lastUpdatedAt)}
                >
                  {formatArchivalTimestamp(conflict.lastUpdatedAt)}
                </time>
              </>
            )}
          </span>
        </div>

        <p className={cx(wikiPanelStyles, 'wiki-conflict-copy')}>
          Another editor removed this record from the archive while you were editing. Your draft cannot be
          saved until the removal is reverted in Revision History.
        </p>

        <div className={cx(wikiPanelStyles, 'wiki-conflict-actions')}>
          <button type="button" className={cx(controlStyles, 'pill-btn active')} onClick={onDiscardDraft}>
            Discard Draft
          </button>
          {inRouter ? (
            <Link to="/changes" className={cx(controlStyles, 'pill-btn')}>
              Open Revision History
            </Link>
          ) : (
            <a href="/changes" className={cx(controlStyles, 'pill-btn')}>
              Open Revision History
            </a>
          )}
        </div>
      </section>
    );
  }

  return (
    <section
      className={cx(wikiPanelStyles, 'wiki-conflict-box')}
      role="alert"
      aria-label="Edit conflict resolution"
    >
      <div className={cx(wikiPanelStyles, 'wiki-conflict-header')}>
        <ConflictBadge label={`Edit Conflict · Server at r${conflict.latestRevisionId}`} />
        <span className={cx(wikiPanelStyles, 'wiki-conflict-meta')}>
          {conflict.lastAuthorName ? `Updated by ${conflict.lastAuthorName}` : 'Updated by another editor'}
          {conflict.lastUpdatedAt && (
            <>
              {' · '}
              <time
                dateTime={conflict.lastUpdatedAt}
                title={formatExactTimestampTitle(conflict.lastUpdatedAt)}
              >
                {formatArchivalTimestamp(conflict.lastUpdatedAt)}
              </time>
            </>
          )}
        </span>
      </div>

      <p className={cx(wikiPanelStyles, 'wiki-conflict-copy')}>
        Another editor saved a newer revision while your draft was open. Review the differences below. Keeping
        your edits overwrites conflicting server fields with your edits and keeps server changes on fields you
        did not touch.
      </p>

      <RevisionDiffView
        before={conflict.latestSnapshot}
        after={localDraft}
        beforeLabel={`Server (r${conflict.latestRevisionId})`}
        afterLabel="Your draft"
        compact
      />

      <div className={cx(wikiPanelStyles, 'wiki-conflict-actions')}>
        <button type="button" className={cx(controlStyles, 'pill-btn active')} onClick={onRebaseAndRetry}>
          Keep My Edits &amp; Save Now
        </button>
        <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onRebaseToEdit}>
          Merge &amp; Review in Editor
        </button>
        <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onAcceptServer}>
          Discard My Edits &amp; Reload Latest
        </button>
      </div>
    </section>
  );
};
