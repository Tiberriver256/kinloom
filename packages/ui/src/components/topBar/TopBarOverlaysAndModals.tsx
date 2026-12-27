import type React from 'react';
import { Suspense } from 'react';
import { cx } from '../../lib/cx.js';
import topBarStyles from '../ExplorerTopBar.module.css';
import { lazyImport } from '../lazyImport.js';
import { CanvasRevealIcon } from './TopBarIcons.js';
import type { TopBarModalsProps } from './TopBarModals.js';

const LazyTopBarModals = lazyImport(async () => {
  const module = await import('./TopBarModals.js');
  return { default: module.TopBarModals };
});

export interface TopBarOverlaysAndModalsProps extends TopBarModalsProps {
  readonly canvasChromeCollapsible: boolean;
  readonly isMobileViewport: boolean;
  readonly effectiveHidden: boolean;
  readonly accountOpen: boolean;
  readonly accountMenuNode: React.ReactNode;
  readonly onRevealNav: () => void;
  readonly onDismissScrim: () => void;
}

export const TopBarOverlaysAndModals: React.FC<TopBarOverlaysAndModalsProps> = ({
  canvasChromeCollapsible,
  isMobileViewport,
  effectiveHidden,
  accountOpen,
  accountMenuNode,
  onRevealNav,
  onDismissScrim,
  ...modalProps
}) => {
  const hasOpenModal =
    (modalProps.isInviteViewer && modalProps.signInOpen) ||
    modalProps.shareModalMode !== null ||
    modalProps.calendarModalOpen ||
    modalProps.podcastModalOpen ||
    modalProps.iosInstallGuideOpen;

  return (
    <>
      {canvasChromeCollapsible && isMobileViewport && effectiveHidden && (
        <button
          type="button"
          className={cx(topBarStyles, 'topbar-canvas-reveal-btn')}
          data-testid="canvas-reveal-nav-btn"
          aria-label="Show navigation"
          title="Show navigation"
          onClick={onRevealNav}
        >
          <CanvasRevealIcon />
        </button>
      )}
      {accountOpen && (
        <div
          className={cx(topBarStyles, 'topbar-mobile-scrim')}
          aria-hidden="true"
          data-testid="mobile-menu-scrim"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onDismissScrim();
          }}
        />
      )}
      {isMobileViewport && accountMenuNode}
      {hasOpenModal && (
        <Suspense fallback={null}>
          <LazyTopBarModals {...modalProps} />
        </Suspense>
      )}
    </>
  );
};
