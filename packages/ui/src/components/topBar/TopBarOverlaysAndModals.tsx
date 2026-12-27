import type React from 'react';
import { Suspense } from 'react';
import { cx } from '../../lib/cx.js';
import topBarStyles from '../ExplorerTopBar.module.css';
import { lazyImport } from '../lazyImport.js';
import { CanvasRevealIcon } from './TopBarIcons.js';

const LazyTopBarModals = lazyImport(async () => {
  const module = await import('./TopBarModals.js');
  return { default: module.TopBarModals };
});

export interface TopBarOverlaysAndModalsProps {
  readonly canvasChromeCollapsible: boolean;
  readonly isMobileViewport: boolean;
  readonly effectiveHidden: boolean;
  readonly accountOpen: boolean;
  readonly accountMenuNode: React.ReactNode;
  readonly isInviteViewer: boolean;
  readonly signInOpen: boolean;
  readonly inviteLabel: string | null | undefined;
  readonly shareModalMode: 'archive' | 'page' | null;
  readonly sharePathname: string;
  readonly shareSearch: string;
  readonly calendarModalOpen: boolean;
  readonly podcastModalOpen: boolean;
  readonly iosInstallGuideOpen: boolean;
  readonly siteTitle: string;
  readonly onRevealNav: () => void;
  readonly onDismissScrim: () => void;
  readonly onCloseSignIn: () => void;
  readonly onCloseShare: () => void;
  readonly onCloseCalendar: () => void;
  readonly onClosePodcast: () => void;
  readonly onCloseIosInstallGuide: () => void;
  readonly onRequestCalendarSignIn?: (() => void) | undefined;
  readonly onRequestPodcastSignIn?: (() => void) | undefined;
}

export const TopBarOverlaysAndModals: React.FC<TopBarOverlaysAndModalsProps> = ({
  canvasChromeCollapsible,
  isMobileViewport,
  effectiveHidden,
  accountOpen,
  accountMenuNode,
  isInviteViewer,
  signInOpen,
  inviteLabel,
  shareModalMode,
  sharePathname,
  shareSearch,
  calendarModalOpen,
  podcastModalOpen,
  iosInstallGuideOpen,
  siteTitle,
  onRevealNav,
  onDismissScrim,
  onCloseSignIn,
  onCloseShare,
  onCloseCalendar,
  onClosePodcast,
  onCloseIosInstallGuide,
  onRequestCalendarSignIn,
  onRequestPodcastSignIn,
}) => {
  const hasOpenModal =
    (isInviteViewer && signInOpen) ||
    shareModalMode !== null ||
    calendarModalOpen ||
    podcastModalOpen ||
    iosInstallGuideOpen;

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
          <LazyTopBarModals
            isInviteViewer={isInviteViewer}
            signInOpen={signInOpen}
            inviteLabel={inviteLabel}
            shareModalMode={shareModalMode}
            sharePathname={sharePathname}
            shareSearch={shareSearch}
            calendarModalOpen={calendarModalOpen}
            podcastModalOpen={podcastModalOpen}
            iosInstallGuideOpen={iosInstallGuideOpen}
            siteTitle={siteTitle}
            onCloseSignIn={onCloseSignIn}
            onCloseShare={onCloseShare}
            onCloseCalendar={onCloseCalendar}
            onClosePodcast={onClosePodcast}
            onCloseIosInstallGuide={onCloseIosInstallGuide}
            onRequestCalendarSignIn={onRequestCalendarSignIn}
            onRequestPodcastSignIn={onRequestPodcastSignIn}
          />
        </Suspense>
      )}
    </>
  );
};
