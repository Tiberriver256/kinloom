import type React from 'react';
import { cx } from '../../lib/cx.js';
import { formatCalloutSummaryText } from '../../lib/discussionModel.js';
import { useOptionalDiscussionMode } from './DiscussionModeContext.js';
import styles from './Discussions.module.css';

export const DiscussionCalloutBar: React.FC = () => {
  const ctx = useOptionalDiscussionMode();
  if (!ctx || !ctx.isAvailable) {
    return null;
  }

  const { isDiscussionMode, counts, toggleDiscussionMode, permissions, loading } = ctx;
  const summaryText =
    loading && counts.totalThreads === 0 ? 'Loading family discussions…' : formatCalloutSummaryText(counts);

  return (
    <section
      className={cx(
        styles,
        isDiscussionMode
          ? 'discussion-callout-bar discussion-callout-bar-active print-hide'
          : 'discussion-callout-bar print-hide'
      )}
      aria-label="Family discussion controls"
    >
      <div className={cx(styles, 'discussion-callout-copy')}>
        {isDiscussionMode && <span className={cx(styles, 'discussion-callout-badge')}>Discussion Mode</span>}
        <span className={cx(styles, 'discussion-callout-summary')}>{summaryText}</span>
        {isDiscussionMode && permissions.canContribute && (
          <span className={cx(styles, 'discussion-callout-hint')}>
            Highlight a passage or select Comment on section to add a note.
          </span>
        )}
      </div>

      <div className={cx(styles, 'discussion-callout-actions')}>
        <button
          type="button"
          className={cx(styles, 'discussion-toggle-btn')}
          aria-pressed={isDiscussionMode}
          onClick={toggleDiscussionMode}
        >
          {isDiscussionMode ? 'Exit Discussion Mode' : 'Turn on Discussion Mode'}
        </button>
      </div>
    </section>
  );
};
