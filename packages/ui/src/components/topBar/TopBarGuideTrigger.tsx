import type React from 'react';
import { cx, joinClasses } from '../../lib/cx.js';
import topBarStyles from '../ExplorerTopBar.module.css';
import wikiChromeStyles from '../wiki/WikiChrome.module.css';

export interface TopBarGuideTriggerProps {
  readonly guideMenuId: string;
  readonly guideOpen: boolean;
  readonly totalCount: number;
  readonly completedCount: number;
  readonly guideMenuRef: React.RefObject<HTMLDivElement | null>;
  readonly guideTriggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly onToggleGuide: () => void;
  readonly onPreloadGuideMenu?: (() => void) | undefined;
  readonly guideMenuPanelNode?: React.ReactNode;
}

export const TopBarGuideTrigger: React.FC<TopBarGuideTriggerProps> = ({
  guideMenuId,
  guideOpen,
  totalCount,
  completedCount,
  guideMenuRef,
  guideTriggerRef,
  onToggleGuide,
  onPreloadGuideMenu,
  guideMenuPanelNode,
}) => {
  const hasIncompleteBadge = totalCount > 0 && completedCount < totalCount;
  const triggerProgressId = `${guideMenuId}-trigger-progress`;

  return (
    <div
      className={joinClasses(
        cx(wikiChromeStyles, 'topbar-account'),
        cx(topBarStyles, 'nav-pill-desktop-only topbar-guide-desktop-only')
      )}
      ref={guideMenuRef}
    >
      <button
        ref={guideTriggerRef}
        type="button"
        className={cx(topBarStyles, `topbar-utility-btn nav-guide-btn ${guideOpen ? 'active' : ''}`)}
        aria-haspopup="menu"
        aria-expanded={guideOpen}
        aria-controls={guideMenuId}
        aria-describedby={hasIncompleteBadge ? triggerProgressId : undefined}
        onMouseEnter={onPreloadGuideMenu}
        onFocus={onPreloadGuideMenu}
        onClick={onToggleGuide}
      >
        <span>Guide</span>
      </button>
      {hasIncompleteBadge && (
        <span id={triggerProgressId} className="visually-hidden">
          {`${completedCount} of ${totalCount} chapters completed`}
        </span>
      )}
      {guideMenuPanelNode}
    </div>
  );
};
