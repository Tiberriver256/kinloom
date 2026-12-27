import type React from 'react';
import { Suspense } from 'react';
import { cx } from '../../lib/cx.js';
import topBarStyles from '../ExplorerTopBar.module.css';
import { lazyImport } from '../lazyImport.js';
import { CanvasRevealIcon } from './TopBarIcons.js';

const LazyTopBarShareModal = lazyImport(async () => {
  const module = await import('../share/TopBarShareModal.js');
  return { default: module.TopBarShareModal };
});
const LazySubscribeCalendarModal = lazyImport(async () => {
  const module = await import('../SubscribeCalendarModal.js');
  return { default: module.SubscribeCalendarModal };
});
const LazySubscribePodcastModal = lazyImport(async () => {
  const module = await import('../SubscribePodcastModal.js');
  return { default: module.SubscribePodcastModal };
});
const LazySignInModal = lazyImport(async () => {
  const module = await import('../wiki/SignInModal.js');
  return { default: module.SignInModal };
});
const LazyIosInstallGuideModal = lazyImport(async () => {
  const module = await import('./IosInstallGuideModal.js');
  return { default: module.IosInstallGuideModal };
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
}) => (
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
    <Suspense fallback={null}>
      {isInviteViewer && signInOpen && (
        <LazySignInModal open={signInOpen} inviteLabel={inviteLabel ?? undefined} onClose={onCloseSignIn} />
      )}
      {shareModalMode !== null && (
        <LazyTopBarShareModal
          mode={shareModalMode}
          pathname={sharePathname}
          search={shareSearch}
          onClose={onCloseShare}
        />
      )}
      {calendarModalOpen && (
        <LazySubscribeCalendarModal
          open={true}
          onClose={onCloseCalendar}
          onRequestSignIn={isInviteViewer ? onRequestCalendarSignIn : undefined}
        />
      )}
      {podcastModalOpen && (
        <LazySubscribePodcastModal
          open={true}
          onClose={onClosePodcast}
          onRequestSignIn={isInviteViewer ? onRequestPodcastSignIn : undefined}
        />
      )}
      {iosInstallGuideOpen && (
        <LazyIosInstallGuideModal open={true} siteTitle={siteTitle} onClose={onCloseIosInstallGuide} />
      )}
    </Suspense>
  </>
);
