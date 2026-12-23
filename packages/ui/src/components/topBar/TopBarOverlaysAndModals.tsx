import type React from 'react';
import { Suspense } from 'react';
import { cx } from '../../lib/cx.js';
import topBarStyles from '../ExplorerTopBar.module.css';
import { lazyImport } from '../lazyImport.js';
import { CanvasRevealIcon } from './TopBarIcons.js';

const LazyShareInviteModal = lazyImport(async () => {
  const module = await import('../ShareInviteModal.js');
  return { default: module.ShareInviteModal };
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
  readonly shareTargetPath: string;
  readonly calendarModalOpen: boolean;
  readonly podcastModalOpen: boolean;
  readonly sharePageTitle?: string | undefined;
  readonly shareIsLiving?: boolean | undefined;
  readonly onRevealNav: () => void;
  readonly onDismissScrim: () => void;
  readonly onCloseSignIn: () => void;
  readonly onCloseShare: () => void;
  readonly onCloseCalendar: () => void;
  readonly onClosePodcast: () => void;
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
  shareTargetPath,
  calendarModalOpen,
  podcastModalOpen,
  sharePageTitle,
  shareIsLiving,
  onRevealNav,
  onDismissScrim,
  onCloseSignIn,
  onCloseShare,
  onCloseCalendar,
  onClosePodcast,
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
        <LazyShareInviteModal
          open={true}
          mode={shareModalMode}
          targetPath={shareTargetPath}
          pageTitle={sharePageTitle}
          isLiving={shareIsLiving}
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
    </Suspense>
  </>
);
