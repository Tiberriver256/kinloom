import type React from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { cx } from '../../lib/cx.js';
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
 * views (Family Notes, History) quietly aside. Returns null on read-only static demos.
 */
export const WikiActionBar: React.FC<WikiActionBarProps> = ({
  activeTab,
  onSelectTab,
  revisionCount,
  talkCount,
  onUploadMedia,
  entityLabel = 'page',
  isLiving = false,
}) => {
  const { capabilities } = useArchiveData();

  if (!hasAnyWikiSurface(capabilities)) {
    return null;
  }

  const viewingSubPanel = activeTab === 'history' || activeTab === 'talk';

  return (
    <div
      className={cx(wikiChromeStyles, 'wiki-action-bar print-hide')}
      role="region"
      aria-label={`Contribute to ${entityLabel}`}
    >
      <WikiActionBarPrimary
        viewingSubPanel={viewingSubPanel}
        canEdit={capabilities.canEdit}
        canUploadMedia={capabilities.canUploadMedia}
        onSelectTab={onSelectTab}
        onUploadMedia={onUploadMedia}
      />

      <WikiActionBarSecondary
        activeTab={activeTab}
        onSelectTab={onSelectTab}
        hasTalk={capabilities.hasTalk}
        hasRevisionHistory={capabilities.hasRevisionHistory}
        talkCount={talkCount}
        revisionCount={revisionCount}
        entityLabel={entityLabel}
        isLiving={isLiving}
      />
    </div>
  );
};
