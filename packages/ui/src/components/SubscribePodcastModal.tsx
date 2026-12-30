import { PODCAST_EPISODE_KINDS, type PodcastEpisodeKind, type PodcastTokenResponse } from '@kinloom/core';
import type React from 'react';
import { useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { cx } from '../lib/cx.js';
import { resolvePodcastFeedSupport } from '../lib/feedSupport.js';
import {
  CATEGORY_MIN_SELECTED_MESSAGE,
  FeedActionFooter,
  FeedCategorySection,
  FeedLinkSection,
  type FeedTokenMessages,
  useCopyFeedLink,
  useFeedToken,
} from './FeedSubscriptionParts.js';
import { ShareInviteModal } from './ShareInviteModal.js';
import { StatusAnnouncer, useStatusAnnouncement } from './StatusAnnouncer.js';
import styles from './SubscribePodcastModal.module.css';
import { buildPlainUrl } from './share/shareUrlHelpers.js';
import {
  buildShareCopy,
  canUseNativeShare,
  isCoarsePointerMobile,
  triggerNativeShare,
} from './shareHelpers.js';

export interface SubscribePodcastModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onRequestSignIn?: (() => void) | undefined;
}

const EPISODE_KIND_OPTIONS: readonly {
  readonly id: PodcastEpisodeKind;
  readonly label: string;
}[] = [
  { id: 'biography', label: 'Biographies' },
  { id: 'family_story', label: 'Family Stories' },
  { id: 'memoir', label: 'Memoirs' },
  { id: 'documentary', label: 'Documentaries' },
];

export function buildPodcastFeedUrls(params: {
  readonly baseFeedUrl: string;
  readonly kinds: readonly PodcastEpisodeKind[];
}): { readonly httpsUrl: string; readonly podcastUrl: string } {
  let url: URL;
  try {
    url = new URL(params.baseFeedUrl);
  } catch {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://archive.example.org';
    url = new URL('/api/podcast/feed.xml', origin);
  }

  const allSelected = params.kinds.length === PODCAST_EPISODE_KINDS.length;
  if (!allSelected && params.kinds.length > 0) {
    url.searchParams.set('kinds', params.kinds.join(','));
  } else {
    url.searchParams.delete('kinds');
  }

  const httpsUrl = url.toString();
  const podcastUrl = httpsUrl.replace(/^https?:\/\//i, 'podcast://');
  return { httpsUrl, podcastUrl };
}

const PODCAST_ROTATE_WARNING =
  'Replacing your link immediately stops your old podcast link and un-downloaded episode playback (HTTP 401, zero grace period) in every podcast app until you re-subscribe with the new link. Your calendar link and other family members are unaffected.';

function computePrivacyNoticeText(effectivePrivate: boolean, isPersonal: boolean): string {
  if (!effectivePrivate) {
    if (isPersonal) {
      return 'Public archive (personal link): living relatives are always excluded. This link is tied to your account. Keep it private, because replacing it immediately stops your old podcast link from working.';
    }
    return 'Public archive feed: living relatives are always excluded to protect privacy.';
  }
  return 'Private feed: living relatives are always excluded. Keep your personal link private. Replacing it immediately stops your old podcast link and un-downloaded episode playback in all podcast apps (your calendar link and other family members are unaffected).';
}

function toggleKindSelection(
  prev: readonly PodcastEpisodeKind[],
  kind: PodcastEpisodeKind
): readonly PodcastEpisodeKind[] {
  if (prev.includes(kind)) {
    return prev.length <= 1 ? prev : prev.filter((k) => k !== kind);
  }
  return PODCAST_EPISODE_KINDS.filter((k) => k === kind || prev.includes(k));
}

const PODCAST_TOKEN_MESSAGES: FeedTokenMessages = {
  loadError: 'Unable to load your personal podcast subscription link.',
  rotateSuccess:
    'New podcast link created. Your previous podcast link no longer works. Re-subscribe in each podcast app with the new link.',
  rotateError: 'Unable to replace your podcast link.',
};

const SubscribePodcastBody: React.FC<{
  supportsPodcastFeeds: boolean;
  showKindFilters: boolean;
  requiresSignInForPrivate: boolean;
  onRequestSignIn?: (() => void) | undefined;
  errorMessage: string | null;
  selectedKinds: readonly PodcastEpisodeKind[];
  onToggleKind: (kind: PodcastEpisodeKind) => void;
  onBlockedKindToggle: () => void;
  privacyNoticeText: string;
  inputId: string;
  canFetchPersonalToken: boolean;
  canRotate: boolean;
  loadingToken: boolean;
  rotating: boolean;
  feedReady: boolean;
  httpsUrl: string;
  podcastUrl: string;
  copied: boolean;
  onCopy: () => void;
  onRotate: () => void;
  onSharePodcastPage: () => void;
}> = ({
  supportsPodcastFeeds,
  showKindFilters,
  requiresSignInForPrivate,
  onRequestSignIn,
  errorMessage,
  selectedKinds,
  onToggleKind,
  onBlockedKindToggle,
  privacyNoticeText,
  inputId,
  canFetchPersonalToken,
  canRotate,
  loadingToken,
  rotating,
  feedReady,
  httpsUrl,
  podcastUrl,
  copied,
  onCopy,
  onRotate,
  onSharePodcastPage,
}) => {
  if (!supportsPodcastFeeds) {
    return (
      <div className={cx(styles, 'podcast-privacy-box')} data-testid="podcast-static-unsupported">
        <p className={cx(styles, 'podcast-privacy-text')}>
          RSS podcast feeds are not available for this archive. You can still listen to narrated stories
          directly on this site.
        </p>
      </div>
    );
  }
  if (requiresSignInForPrivate) {
    return (
      <div data-testid="podcast-signin-required">
        <div className={cx(styles, 'podcast-privacy-box')}>
          <p className={cx(styles, 'podcast-privacy-text')}>
            Private archive podcast subscriptions require a signed-in family member account. Invite-only
            viewing links do not include personal podcast subscription links. You can still listen to episodes
            in your browser on the Family Podcast page.
          </p>
        </div>
        {onRequestSignIn && (
          <div className={cx(styles, 'podcast-footer')}>
            <button type="button" className={cx(styles, 'podcast-primary-btn')} onClick={onRequestSignIn}>
              Sign In to Subscribe
            </button>
          </div>
        )}
      </div>
    );
  }
  return (
    <>
      {errorMessage && (
        <div className={cx(styles, 'podcast-error')} role="alert">
          {errorMessage}
        </div>
      )}

      {showKindFilters && (
        <FeedCategorySection
          label="Episode Categories"
          options={EPISODE_KIND_OPTIONS}
          selected={selectedKinds}
          onToggle={onToggleKind}
          onBlockedToggle={onBlockedKindToggle}
        />
      )}

      <div className={cx(styles, 'podcast-privacy-box')}>
        <p className={cx(styles, 'podcast-privacy-text')}>{privacyNoticeText}</p>
      </div>

      <FeedLinkSection
        styles={styles}
        classPrefix="podcast"
        inputId={inputId}
        isPersonal={canFetchPersonalToken}
        loadingToken={loadingToken}
        feedReady={feedReady}
        httpsUrl={httpsUrl}
        copied={copied}
        onCopy={onCopy}
      />

      <FeedActionFooter
        styles={styles}
        classPrefix="podcast"
        feedReady={feedReady}
        appUrl={podcastUrl}
        appButtonLabel="Open in Podcast App"
        canRotate={canRotate}
        rotating={rotating}
        loadingToken={loadingToken}
        rotateWarningText={PODCAST_ROTATE_WARNING}
        onRotate={onRotate}
      />

      <p className={cx(styles, 'podcast-app-fallback-hint')}>
        If &ldquo;Open in Podcast App&rdquo; does not launch your app, copy the link above and add it via
        &ldquo;Follow by URL&rdquo; or &ldquo;Add RSS feed&rdquo;.
      </p>

      <div className={cx(styles, 'podcast-share-page-row')}>
        <button
          type="button"
          className={cx(styles, 'podcast-share-page-btn')}
          data-testid="podcast-share-page-btn"
          onClick={onSharePodcastPage}
        >
          Share Web Page (/podcast)
        </button>
        <span className={cx(styles, 'podcast-share-page-note')}>No personal token is shared.</span>
      </div>
    </>
  );
};

function derivePodcastModalAccess(params: {
  readonly dataSource: ReturnType<typeof useArchiveData>['dataSource'];
  readonly siteConfig: ReturnType<typeof useArchiveData>['siteConfig'];
  readonly session: ReturnType<typeof useArchiveData>['session'];
  readonly bundle: ReturnType<typeof useArchiveData>['bundle'];
}) {
  const podcastSupport = resolvePodcastFeedSupport(params.dataSource, params.siteConfig.site.canonicalUrl);
  const isSignedInUser = Boolean(params.session?.authenticated && params.session.principal_kind === 'user');
  const isPrivateArchive = params.bundle?.meta.build_mode === 'private';
  const requiresSignInForPrivate = isPrivateArchive && !isSignedInUser;
  const canFetchPersonalToken = Boolean(isSignedInUser && params.dataSource.getPodcastToken);
  // Suppress canonical static feed URLs on private archives even when token helpers are unavailable.
  const staticPodcastUrl = isPrivateArchive ? null : podcastSupport.staticPodcastUrl;
  const isStaticPodcastFeed = isPrivateArchive ? false : podcastSupport.isStaticPodcastFeed;
  return {
    supportsPodcastFeeds: isPrivateArchive
      ? Boolean(params.dataSource.getPodcastToken)
      : podcastSupport.supportsPodcastFeeds,
    staticPodcastUrl,
    isStaticPodcastFeed,
    isPrivateArchive,
    requiresSignInForPrivate,
    canFetchPersonalToken,
    canRotate: Boolean(canFetchPersonalToken && params.dataSource.rotatePodcastToken),
  };
}

function resolvePodcastFallbackOrigin(): string {
  if (typeof window !== 'undefined' && window.location.origin) {
    return window.location.origin;
  }
  return 'https://archive.example.org';
}

const SubscribePodcastModalContent: React.FC<SubscribePodcastModalProps> = ({
  open,
  onClose,
  onRequestSignIn,
}) => {
  const { bundle, siteConfig, session, dataSource, baseUrl } = useArchiveData();
  const titleId = useId();
  const inputId = useId();
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const dialogRef = useDialogFocusTrap<HTMLDivElement>({ open: open && !shareModalOpen, onClose });

  const access = derivePodcastModalAccess({ dataSource, siteConfig, session, bundle });
  const [selectedKinds, setSelectedKinds] = useState<readonly PodcastEpisodeKind[]>(PODCAST_EPISODE_KINDS);

  const { message: statusMessage, announce: announceStatus } = useStatusAnnouncement();

  const { tokenInfo, loadingToken, rotating, errorMessage, handleRotateToken } =
    useFeedToken<PodcastTokenResponse>({
      open,
      canFetchPersonalToken: access.canFetchPersonalToken,
      dataSource,
      getToken: dataSource.getPodcastToken,
      rotateToken: dataSource.rotatePodcastToken,
      messages: PODCAST_TOKEN_MESSAGES,
      onStatusMessage: announceStatus,
    });

  const fallbackOrigin = resolvePodcastFallbackOrigin();
  const handleSharePodcastPage = (): void => {
    if (!access.isPrivateArchive && canUseNativeShare() && isCoarsePointerMobile()) {
      const url = buildPlainUrl('/podcast', baseUrl);
      const copy = buildShareCopy({
        archiveTitle: siteConfig.site.title,
        mode: 'page',
        kind: 'podcast',
        pageTitle: 'Family Podcast',
        isLiving: false,
        isPrivate: false,
        includeInvite: false,
        url,
      });
      void triggerNativeShare({ title: copy.nativeTitle, url }).then((outcome) => {
        if (outcome === 'unsupported') {
          setShareModalOpen(true);
        }
      });
      return;
    }
    setShareModalOpen(true);
  };

  const baseFeedUrl =
    tokenInfo?.feed_url ?? access.staticPodcastUrl ?? `${fallbackOrigin}/api/podcast/feed.xml`;
  const effectivePrivate = tokenInfo ? tokenInfo.archive_mode === 'private' : access.isPrivateArchive;

  const { httpsUrl, podcastUrl } = useMemo(
    () =>
      buildPodcastFeedUrls({
        baseFeedUrl,
        kinds: access.isStaticPodcastFeed ? PODCAST_EPISODE_KINDS : selectedKinds,
      }),
    [baseFeedUrl, access.isStaticPodcastFeed, selectedKinds]
  );

  const { copied, handleCopyLink } = useCopyFeedLink(
    httpsUrl,
    'Podcast subscription link copied to clipboard.',
    announceStatus
  );

  const privacyNoticeText = computePrivacyNoticeText(effectivePrivate, access.canFetchPersonalToken);
  const feedReady =
    access.supportsPodcastFeeds &&
    !access.requiresSignInForPrivate &&
    !loadingToken &&
    (!access.canFetchPersonalToken || Boolean(tokenInfo));

  if (shareModalOpen) {
    return (
      <ShareInviteModal
        open={true}
        onClose={() => {
          setShareModalOpen(false);
          onClose();
        }}
        mode="page"
        shareKind="podcast"
        targetPath="/podcast"
        pageTitle="Family Podcast"
        isLiving={false}
      />
    );
  }

  const modalContent = (
    <div className={cx(styles, 'podcast-backdrop')} data-testid="subscribe-podcast-backdrop">
      <button
        type="button"
        className={cx(styles, 'podcast-backdrop-dismiss')}
        aria-label="Close podcast subscription dialog"
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        ref={dialogRef}
        className={cx(styles, 'podcast-dialog')}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="subscribe-podcast-modal"
      >
        <div className={cx(styles, 'podcast-header')}>
          <h2 id={titleId} className={cx(styles, 'podcast-title')}>
            Subscribe to Family Podcast
          </h2>
          <button
            type="button"
            className={cx(styles, 'podcast-close-btn')}
            aria-label="Close podcast subscription dialog"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        {access.supportsPodcastFeeds && (
          <p className={cx(styles, 'podcast-subtitle')}>
            Listen to narrated biographies, family stories, memoirs, and documentaries in Apple Podcasts,
            Pocket Casts, or any RSS podcast app. Unlisted from public directories; subscribe using the link
            below.
          </p>
        )}

        <SubscribePodcastBody
          supportsPodcastFeeds={access.supportsPodcastFeeds}
          showKindFilters={!access.isStaticPodcastFeed}
          requiresSignInForPrivate={access.requiresSignInForPrivate}
          onRequestSignIn={onRequestSignIn}
          errorMessage={errorMessage}
          selectedKinds={selectedKinds}
          onToggleKind={(kind) => {
            setSelectedKinds((prev) => toggleKindSelection(prev, kind));
          }}
          onBlockedKindToggle={() => {
            announceStatus(CATEGORY_MIN_SELECTED_MESSAGE);
          }}
          privacyNoticeText={privacyNoticeText}
          inputId={inputId}
          canFetchPersonalToken={access.canFetchPersonalToken}
          canRotate={access.canRotate}
          loadingToken={loadingToken}
          rotating={rotating}
          feedReady={feedReady}
          httpsUrl={httpsUrl}
          podcastUrl={podcastUrl}
          copied={copied}
          onCopy={() => {
            void handleCopyLink();
          }}
          onRotate={() => {
            void handleRotateToken();
          }}
          onSharePodcastPage={handleSharePodcastPage}
        />

        {statusMessage && (
          <output aria-hidden="true" className={cx(styles, 'podcast-status')}>
            {statusMessage}
          </output>
        )}
        <StatusAnnouncer message={statusMessage} />
      </div>
    </div>
  );

  return typeof document === 'undefined' ? modalContent : createPortal(modalContent, document.body);
};

export const SubscribePodcastModal: React.FC<SubscribePodcastModalProps> = (props) => {
  if (!props.open) {
    return null;
  }
  return <SubscribePodcastModalContent {...props} />;
};
