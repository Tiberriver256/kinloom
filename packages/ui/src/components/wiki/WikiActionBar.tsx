import type React from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { cx } from '../../lib/cx.js';
import type { ShareContentKind } from '../shareHelpers.js';
import { WikiActionBarPrimary, WikiActionBarSecondary, type WikiEntityTab } from './WikiActionBarParts.js';
import wikiChromeStyles from './WikiChrome.module.css';

export type { WikiEntityTab };

export interface WikiActionBarProps {
  activeTab: WikiEntityTab;
  onSelectTab: (tab: WikiEntityTab) => void;
  revisionCount?: number | null;
  talkCount?: number | null;
  onUploadMedia?: () => void;
  onCreateRecord?: () => void;
  entityLabel?: string;
  shareKind?: ShareContentKind | undefined;
  isLiving?: boolean;
}

function hasAnyWikiSurface(capabilities: {
  canEdit: boolean;
  hasRevisionHistory: boolean;
  hasTalk: boolean;
  canUploadMedia: boolean;
}): boolean {
  return (
    capabilities.canEdit ||
    capabilities.hasRevisionHistory ||
    capabilities.hasTalk ||
    capabilities.canUploadMedia
  );
}

/**
 * Calm, plain-language contributor bar for person and place pages.
 * Keeps primary actions (Edit Page, Add Photo) obvious and tucks secondary
 * views (Family Notes, History, Share) quietly aside. Always renders Share
 * even on read-only static archives.
 */
export const WikiActionBar: React.FC<WikiActionBarProps> = ({
  activeTab,
  onSelectTab,
  revisionCount,
  talkCount,
  onUploadMedia,
  entityLabel = 'page',
  shareKind,
  isLiving = false,
}) => {
  const { capabilities } = useArchiveData();
  const hasWikiSurface = hasAnyWikiSurface(capabilities);
  const viewingSubPanel = activeTab === 'history' || activeTab === 'talk';
  const safeEntityLabel = isLiving ? 'page' : entityLabel;
  const regionAriaLabel = hasWikiSurface
    ? `Contribute to ${safeEntityLabel}`
    : safeEntityLabel !== 'page'
      ? `Actions for ${safeEntityLabel}`
      : 'Page actions';

  return (
    <div
      className={cx(wikiChromeStyles, 'wiki-action-bar print-hide')}
      role="region"
      aria-label={regionAriaLabel}
    >
      {hasWikiSurface && (
        <WikiActionBarPrimary
          viewingSubPanel={viewingSubPanel}
          canEdit={capabilities.canEdit}
          canUploadMedia={capabilities.canUploadMedia}
          onSelectTab={onSelectTab}
          onUploadMedia={onUploadMedia}
        />
      )}

      <WikiActionBarSecondary
        activeTab={activeTab}
        onSelectTab={onSelectTab}
        hasTalk={capabilities.hasTalk}
        hasRevisionHistory={capabilities.hasRevisionHistory}
        talkCount={talkCount}
        revisionCount={revisionCount}
        entityLabel={entityLabel}
        shareKind={shareKind}
        isLiving={isLiving}
      />
    </div>
  );
};
