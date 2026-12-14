import type React from 'react';
import { useState } from 'react';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { cx } from '../../lib/cx.js';
import { ADMIN_TAB_LABELS } from '../../lib/vocabulary.js';
import type { AdminSectionTabId } from './AdminSettingsShell.js';
import styles from './FirstRunChecklist.module.css';

export interface FirstRunChecklistProps {
  readonly hasInvites: boolean;
  readonly hasAdditionalMembers: boolean;
  readonly storageKey?: string;
  readonly onSelectTab?: (tab: AdminSectionTabId) => void;
}

const DEFAULT_STORAGE_KEY = 'kinloom_admin_first_run_dismissed';

function readDismissed(storageKey: string): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(storageKey) === '1';
  } catch {
    return false;
  }
}

export const FirstRunChecklist: React.FC<FirstRunChecklistProps> = ({
  hasInvites,
  hasAdditionalMembers,
  storageKey = DEFAULT_STORAGE_KEY,
  onSelectTab,
}) => {
  const [dismissed, setDismissed] = useState<boolean>(() => readDismissed(storageKey));

  if (dismissed || (hasInvites && hasAdditionalMembers)) {
    return null;
  }

  const handleDismiss = (): void => {
    setDismissed(true);
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(storageKey, '1');
      }
    } catch {
      // Ignore storage quota / private mode restrictions.
    }
  };

  return (
    <section
      className={`${cx(wikiPanelStyles, 'wiki-panel')} ${cx(styles, 'checklist-panel')}`}
      aria-labelledby="admin-first-run-heading"
      data-testid="admin-first-run-checklist"
    >
      <div className={cx(styles, 'checklist-header')}>
        <div>
          <h2
            id="admin-first-run-heading"
            className={`${cx(wikiPanelStyles, 'wiki-panel-title')} ${cx(styles, 'checklist-title')}`}
          >
            Your Archive Is Live — 3 First Steps
          </h2>
          <p className={cx(styles, 'checklist-subtitle')}>
            Your database, privacy defaults, and automatic update safety checks are ready.
          </p>
        </div>
        <button type="button" className={cx(styles, 'checklist-dismiss')} onClick={handleDismiss}>
          Dismiss
        </button>
      </div>

      <ol className={cx(styles, 'checklist-list')}>
        <li className={cx(styles, 'checklist-item')}>
          <span className={cx(styles, hasInvites ? 'checklist-badge is-done' : 'checklist-badge')}>
            {hasInvites ? '✓' : '1'}
          </span>
          <span>
            <strong>Create a family invite link:</strong> Jump to{' '}
            <a href="#invites">{ADMIN_TAB_LABELS.access}</a> to share read-only or editor access with
            relatives.
          </span>
        </li>
        <li className={cx(styles, 'checklist-item')}>
          <span className={cx(styles, 'checklist-badge')}>2</span>
          <span>
            <strong>Confirm automatic updates:</strong> Review your patch cadence and backup checkpoints in{' '}
            {onSelectTab ? (
              <button
                type="button"
                className={cx(styles, 'checklist-inline-btn')}
                onClick={() => {
                  onSelectTab('updates');
                }}
              >
                {ADMIN_TAB_LABELS.updates}
              </button>
            ) : (
              <a href="/admin?tab=updates">{ADMIN_TAB_LABELS.updates}</a>
            )}
            .
          </span>
        </li>
        <li className={cx(styles, 'checklist-item')}>
          <span className={cx(styles, 'checklist-badge')}>3</span>
          <span>
            <strong>Add your first ancestor or import GEDCOM:</strong> Visit the{' '}
            <a href="/">People Directory</a> to add a person inline, or import an existing family tree file
            using the Kinloom CLI.
          </span>
        </li>
      </ol>
    </section>
  );
};
