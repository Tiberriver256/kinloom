import type React from 'react';
import { cx } from '../../lib/cx.js';
import controlStyles from '../../styles/Controls.module.css';
import { SharePageButton } from '../SharePageButton.js';
import type { ShareContentKind } from '../shareHelpers.js';
import wikiChromeStyles from './WikiChrome.module.css';

export type WikiEntityTab = 'read' | 'edit' | 'history' | 'talk';

function formatCountLabel(label: string, count?: number | null): string {
  return typeof count === 'number' ? `${label} (${count})` : label;
}

export interface WikiActionBarPrimaryProps {
  viewingSubPanel: boolean;
  canEdit: boolean;
  canUploadMedia: boolean;
  onSelectTab: (tab: WikiEntityTab) => void;
  onUploadMedia?: (() => void) | undefined;
}

export const WikiActionBarPrimary: React.FC<WikiActionBarPrimaryProps> = ({
  viewingSubPanel,
  canEdit,
  canUploadMedia,
  onSelectTab,
  onUploadMedia,
}) => {
  if (viewingSubPanel) {
    return (
      <div className={cx(wikiChromeStyles, 'wiki-action-primary')}>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
          onClick={() => {
            onSelectTab('read');
          }}
        >
          ← Back to Profile
        </button>
      </div>
    );
  }

  return (
    <div className={cx(wikiChromeStyles, 'wiki-action-primary')}>
      {canEdit && (
        <button
          type="button"
          className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm wiki-btn-with-icon')}
          onClick={() => {
            onSelectTab('edit');
          }}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            aria-hidden="true"
          >
            <path d="M11.5 2.5l2 2L5 13H3v-2l8.5-8.5z" />
          </svg>
          Edit Page
        </button>
      )}

      {canUploadMedia && onUploadMedia && (
        <button
          type="button"
          className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm wiki-btn-with-icon')}
          onClick={onUploadMedia}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            aria-hidden="true"
          >
            <rect x="2" y="3.5" width="12" height="9.5" rx="1.5" />
            <circle cx="8" cy="8.25" r="2.25" />
            <path d="M5.5 3.5l1-1.5h3l1 1.5" />
          </svg>
          Add Photo or Document
        </button>
      )}
    </div>
  );
};

interface WikiTabToggleButtonProps {
  tab: 'talk' | 'history';
  activeTab: WikiEntityTab;
  label: string;
  count?: number | null | undefined;
  onSelectTab: (tab: WikiEntityTab) => void;
}

const WikiTabToggleButton: React.FC<WikiTabToggleButtonProps> = ({
  tab,
  activeTab,
  label,
  count,
  onSelectTab,
}) => {
  const isActive = activeTab === tab;
  return (
    <button
      type="button"
      aria-pressed={isActive}
      className={cx(controlStyles, `pill-btn ${isActive ? 'active' : ''}`)}
      onClick={() => {
        onSelectTab(isActive ? 'read' : tab);
      }}
    >
      {formatCountLabel(label, count)}
    </button>
  );
};

export interface WikiActionBarSecondaryProps {
  activeTab: WikiEntityTab;
  onSelectTab: (tab: WikiEntityTab) => void;
  hasTalk: boolean;
  hasRevisionHistory: boolean;
  talkCount?: number | null | undefined;
  revisionCount?: number | null | undefined;
  entityLabel: string;
  shareKind?: ShareContentKind | undefined;
  isLiving: boolean;
}

export const WikiActionBarSecondary: React.FC<WikiActionBarSecondaryProps> = ({
  activeTab,
  onSelectTab,
  hasTalk,
  hasRevisionHistory,
  talkCount,
  revisionCount,
  entityLabel,
  shareKind,
  isLiving,
}) => (
  <div className={cx(wikiChromeStyles, 'wiki-action-secondary')}>
    <SharePageButton
      shareKind={shareKind}
      pageTitle={entityLabel !== 'page' ? entityLabel : undefined}
      isLiving={isLiving}
      className={cx(controlStyles, 'pill-btn')}
    />
    {hasTalk && (
      <WikiTabToggleButton
        tab="talk"
        activeTab={activeTab}
        label="Family Notes"
        count={talkCount}
        onSelectTab={onSelectTab}
      />
    )}
    {hasRevisionHistory && (
      <WikiTabToggleButton
        tab="history"
        activeTab={activeTab}
        label="History"
        count={revisionCount}
        onSelectTab={onSelectTab}
      />
    )}
  </div>
);
